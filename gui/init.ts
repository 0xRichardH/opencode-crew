import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import { decisionCard } from './decision-cards'
import { canRetry, matchesDecision, type Decision, type DecisionInteraction, type DecisionSelection } from './decision'
import { rows } from './rows'
import { loadPermissions, sortRoots, totalPending, type Row } from './row'
import { LEAD_AGENTS, openCrewPanel } from './panel'

type Activity = Record<string, unknown>
type BoardInput = { sessionID: string; includeOlder?: boolean }
type Board = { roots: Row[]; decisions: Decision[]; olderCount?: number }
type Snapshot = { roots: Row[]; active: Activity | null; olderCount: number; includeOlder: boolean; inbox: Decision[]; delivery: Decision[] }
type Route = Pick<Session, 'id' | 'serverId'>

function sameRoute(route: Route | null, session: Route | null) {
  return route?.id === session?.id && route?.serverId === session?.serverId
}

export default plugin.defineWindow((ctx) => {
  const layout = ctx.GetService('Layout')
  const sessions = ctx.GetService('Sessions')
  const tabs = ctx.GetService('Tabs')
  const server = ctx.GetService('Server')
  const store = ctx.GetService('Store')
  const changed = ctx.CreateSignal<[]>()
  const collapsedBySession = new Map<string, Set<string>>()
  const expandedBySession = new Set<string>()
  const dismissed = store.SessionValue<boolean>('panel-dismissed', false)
  let current: Route | null = null
  let snapshot: Snapshot | undefined
  let failed = false
  let inFlight: object | undefined
  let pendingRefresh = false
  let scheduled: TaskHandle | undefined
  let interaction: DecisionInteraction | undefined
  let actionError: string | undefined
  let deliveryOpen: boolean | undefined

  function isCurrent(route: Route) {
    return current === route && sameRoute(route, sessions.Routed())
  }

  function reset(route: Route | null) {
    current = route
    snapshot = undefined
    failed = false
    inFlight = undefined
    pendingRefresh = false
    scheduled?.cancel()
    scheduled = undefined
    interaction = undefined
    actionError = undefined
    deliveryOpen = undefined
  }

  function collapsedFor(route: Route) {
    const key = JSON.stringify([route.serverId, route.id])
    let set = collapsedBySession.get(key)
    if (!set) {
      set = new Set<string>()
      collapsedBySession.set(key, set)
    }
    return set
  }

  function toggle(route: Route, id: string) {
    if (!isCurrent(route)) return
    const collapsed = collapsedFor(route)
    if (collapsed.has(id)) collapsed.delete(id)
    else collapsed.add(id)
    changed.Fire()
  }

  function toggleOlder(sessionId: string) {
    if (sessionId !== current?.id || inFlight) return
    if (expandedBySession.has(sessionId)) expandedBySession.delete(sessionId)
    else expandedBySession.add(sessionId)
    return refresh()
  }

  async function refresh() {
    const route = current
    const session = sessions.Routed()
    if (!route || !session || !sameRoute(route, session)) return
    if (inFlight) {
      pendingRefresh = true
      return
    }
    const run = {}
    inFlight = run
    const includeOlder = expandedBySession.has(route.id)
    const input: BoardInput = includeOlder ? { sessionID: route.id, includeOlder } : { sessionID: route.id }
    pendingRefresh = false
    changed.Fire()
    const options = { directory: session.directory, server: session.serverId, timeout: 10 }
    try {
      const board = await server.RpcAsync<{ output: Board }, BoardInput>('crew', 'board', input, options)
      if (inFlight !== run || !isCurrent(route)) return
      const output = board.json?.output
      if (!board.ok || !Array.isArray(output?.roots) || !Array.isArray(output?.decisions)) {
        throw new Error(`Crew board unavailable (${board.status})`)
      }
      const loaded = await loadPermissions(output.roots, async (path) => {
        const result = await server.RequestAsync<{ data: unknown[] }>('GET', path, undefined, options)
        return result.ok ? result.json?.data : null
      })
      if (inFlight !== run || !isCurrent(route)) return
      const activity = await server.RequestAsync<{ data: Activity }>(
        'GET',
        '/api/session/active',
        undefined,
        options,
      )
      if (inFlight !== run || !isCurrent(route)) return
      const active = activity.ok ? (activity.json?.data ?? null) : null
      const decisions = output.decisions.filter((decision) => decision.sessionID === route.id)
      snapshot = {
        roots: sortRoots(loaded, active),
        active,
        olderCount: output.olderCount ?? 0,
        includeOlder,
        inbox: decisions.filter((decision) => decision.stage === 'inbox'),
        delivery: decisions.filter((decision) => decision.stage !== 'inbox'),
      }
      const editing = interaction
      if (editing?.phase === 'confirm' && !decisions.some((decision) => matchesDecision(editing.selection, decision))) {
        interaction = undefined
        actionError = 'This decision changed. Review the latest version.'
      }
      failed = false
    } catch (error) {
      if (inFlight !== run || !isCurrent(route)) return
      console.warn('Crew refresh failed', String(error))
      failed = true
      snapshot = undefined
      if (interaction?.phase === 'confirm') interaction = undefined
    } finally {
      if (inFlight === run) {
        inFlight = undefined
        changed.Fire()
        if (pendingRefresh && isCurrent(route)) queueRefresh(route, false)
      }
    }
  }

  function queueRefresh(route: Route, debounced: boolean) {
    if (scheduled) return
    const run = () => {
      if (!isCurrent(route)) return
      scheduled = undefined
      if (layout.PanelState('board', route.id) === 'visible') return refresh()
    }
    scheduled = debounced ? task.delay(0.35, run) : task.defer(run)
  }

  function schedule() {
    if (!current) return
    if (inFlight) {
      pendingRefresh = true
      return
    }
    queueRefresh(current, true)
  }

  function select(id: string) {
    const session = sessions.Routed()
    if (id && session?.id !== id) return
    const route = id && session ? { id: session.id, serverId: session.serverId } : null
    if (!sameRoute(current, route)) {
      reset(route)
      changed.Fire()
    }
    if (current) queueRefresh(current, false)
  }

  function choose(route: Route, selection: DecisionSelection) {
    if (!isCurrent(route) || !snapshot || interaction?.phase === 'sending') return
    const decisions = selection.action.action === 'answer' ? snapshot.inbox : snapshot.delivery
    if (!decisions.some((decision) => matchesDecision(selection, decision))) return
    interaction = { phase: 'confirm', selection }
    actionError = undefined
    changed.Fire()
  }

  function cancel(route: Route, selection: DecisionSelection) {
    if (!isCurrent(route) || interaction?.phase !== 'confirm' || interaction.selection !== selection) return
    interaction = undefined
    changed.Fire()
  }

  async function confirm(route: Route, selection: DecisionSelection) {
    const session = sessions.Routed()
    if (!session || !isCurrent(route) || interaction?.phase !== 'confirm' || interaction.selection !== selection) return
    interaction = { phase: 'sending', selection }
    changed.Fire()
    const { sessionID, ownerID, id, revision } = selection.decision
    try {
      const response = await server.RpcAsync<{ output: { ok: boolean; error?: string } }>(
        'crew',
        'decision',
        { sessionID, ownerID, id, revision, ...selection.action },
        { directory: session.directory, server: session.serverId, timeout: 10 },
      )
      if (!isCurrent(route)) return
      if (response.ok && response.json?.output?.ok) deliveryOpen = true
      else actionError = response.json?.output?.error || 'Crew could not confirm the action. Check the refreshed board.'
    } catch {
      if (isCurrent(route)) actionError = 'Crew could not confirm the action. Check the refreshed board.'
    } finally {
      if (isCurrent(route)) {
        inFlight = undefined
        await refresh()
        if (isCurrent(route)) {
          interaction = undefined
          changed.Fire()
        }
      }
    }
  }

  function autoOpen() {
    const session = sessions.Routed()
    if (!session) return
    openCrewPanel(
      session,
      (id) => dismissed.Get(id),
      layout.PanelState('board', session.id),
      (id) => layout.OpenPanel('board', { sessionId: id }),
    )
  }

  function syncRouted() {
    const session = sessions.Routed()
    if (session && layout.PanelState('board', session.id) === 'visible') select(session.id)
    else select('')
    autoOpen()
  }

  for (const prefix of [
    'session.created',
    'session.execution.',
    'session.idle',
    'session.archived',
    'session.unarchived',
    'session.deleted',
    'session.renamed',
    'session.moved',
    'permission.',
    'form.',
    'rpc.crew.decision',
  ]) {
    server.OnEvent(prefix).Connect(schedule)
  }
  server.Connected.Connect((connected) => {
    if (connected) return schedule()
    reset(current && { ...current })
    failed = true
    changed.Fire()
  })
  sessions.RoutedChanged.Connect(syncRouted)
  sessions.Changed.Connect(autoOpen)
  ctx.AddCommand({
    id: 'open',
    title: 'Toggle Crew',
    requiresSession: true,
    slash: { name: 'crew' },
    run: () => {
      const session = sessions.Routed()
      if (session && layout.PanelState('board', session.id) === 'closed') {
        dismissed.Set(session.id, false)
      }
      layout.TogglePanel('board')
    },
  })
  ctx.AddPanel({
    id: 'board',
    title: 'Crew',
    tabTitle: (sessionId) => {
      changed.Version()
      if (!current || sessionId !== current.id || !isCurrent(current) || !snapshot) return 'Crew'
      const count = totalPending(snapshot.roots) + snapshot.inbox.length
      return count > 0 ? `Crew (${count})` : 'Crew'
    },
    icon: 'branch-out',
    width: 380,
    onFocus: (props) => select(props.sessionId),
    onClose: (props) => {
      dismissed.Set(props.sessionId, true)
      if (props.sessionId === current?.id) select('')
    },
    render: (_view, props) => {
      const session = sessions.Routed()
      if (!session || session.id !== props.sessionId)
        return ui.text('Open a thread to see its assignments.', { pad: 16 })
      const route = sameRoute(current, session) ? current : null
      const data = route ? snapshot : undefined
      const olderCount = data?.olderCount ?? 0
      const count = data ? data.roots.length + olderCount : undefined
      const includeOlder = data?.includeOlder ?? expandedBySession.has(session.id)
      const olderLabel = includeOlder ? 'Hide older' : olderCount > 0 ? `Show ${olderCount} older` : undefined
      const pending = totalPending(data?.roots ?? [])
const refreshing = !!route && inFlight !== undefined
      const boardFailed = route && failed
      const message = boardFailed
        ? 'Crew could not reach the board. Check the plugin and retry.'
        : !data
          ? 'Reading assignments…'
          : session.agent && LEAD_AGENTS.has(session.agent)
            ? 'No dispatches recorded yet. Crew tracks new assignments from this thread after installation. Reusing an older session does not add it.'
            : 'Open the lead thread that dispatched the work.'
      const work = route && data?.roots.length ? rows(
        data.roots,
        data.active,
        collapsedFor(route),
        (id) => toggle(route, id),
        (sessionId) => {
          if (isCurrent(route)) tabs.Open({ sessionId, server: route.serverId })
        },
        props.width,
      ) : [ui.text(message, { pad: 12, color: boardFailed ? 'status-danger' : 'text-weak', wrap: true })]
      const ownerTitles = new Map(data?.roots.filter((row) => row.directory).map((row) => [row.id, row.title]))
      const cards = (decisions: Decision[], target: Route) => {
        const controls = {
          interaction,
          choose: (selection: DecisionSelection) => choose(target, selection),
          confirm: (selection: DecisionSelection) => confirm(target, selection),
          cancel: (selection: DecisionSelection) => cancel(target, selection),
        }
        return decisions.map((decision) => decisionCard(
          decision,
          ownerTitles.get(decision.ownerID) || decision.ownerID,
          session.title || session.id,
          controls,
        ))
      }
      const undelivered = data?.delivery.filter(canRetry).length ?? 0
      return ui.col({ w: 'full', h: 'full' }, [
        ui.row({ px: 14, py: 12, gap: 8, align: 'center' }, [
          ui.col({ grow: 1, shrink: true, gap: 3 }, [
            ui.text(session.title, { truncate: true, weight: 'semibold', size: 15, color: 'text-strong' }),
            ui.text(count === undefined ? 'Assignments' : `${count} assignment${count === 1 ? '' : 's'}`, {
              size: 12,
              color: 'text-weak',
            }),
          ]),
          pending > 0 &&
            ui.badge({
              text: `${pending} pending`,
              variant: 'warning',
              help: 'Native forms and permissions across all workers',
            }),
          ui.iconButton({
            icon: 'refresh',
            label: refreshing ? 'Refreshing Crew' : 'Refresh Crew',
            help: refreshing ? 'Refreshing…' : 'Refresh Crew',
            variant: 'ghost',
            disabled: Boolean(refreshing),
            opacity: refreshing ? 0.5 : 1,
            onPress: refresh,
          }),
        ]),
        ui.box({ h: 1, fill: 'border-weak' }),
        ui.col({ grow: 1, scrollY: true, px: 6, py: 6 }, [
          route && actionError && ui.text(actionError, { px: 8, py: 6, color: 'status-danger', wrap: true }),
          route && data && ui.col({ w: 'full', gap: 4 }, [
            ui.row({ px: 8, py: 4, gap: 6, align: 'center' }, [
              ui.text('Inbox', { weight: 'semibold', size: 13, color: 'text-strong' }),
              data.inbox.length > 0 && ui.badge({ text: String(data.inbox.length), variant: 'warning' }),
            ]),
            data.inbox.length > 0 ? ui.col({ gap: 3 }, cards(data.inbox, route))
              : ui.text('No choices to confirm.', { px: 8, size: 12, color: 'text-weak' }),
            data.delivery.length > 0 && ui.collapsible({
              title: 'Decision delivery',
              badge: undelivered > 0 ? `${undelivered} unconfirmed` : String(data.delivery.length),
              open: deliveryOpen ?? (undelivered > 0),
              size: 'small',
              ghost: true,
              onToggle: (event) => {
                if (!isCurrent(route)) return
                deliveryOpen = event.open
                changed.Fire()
              },
            }, cards(data.delivery, route)),
            ui.box({ h: 1, fill: 'border-weak', my: 3 }),
            ui.text('Work', { px: 8, py: 4, weight: 'semibold', size: 13, color: 'text-strong' }),
          ]),
          ...work,
        ]),
        ui.box({ h: 1, fill: 'border-weak' }),
        olderLabel &&
          ui.row({ px: 8, pt: 4 }, [
            ui.button({
              text: olderLabel,
              variant: 'ghost',
              size: 'small',
              disabled: refreshing,
              onPress: () => toggleOlder(session.id),
            }),
          ]),
        ui.text('Open a session to review its forms and permissions.', {
          px: 14,
          py: 10,
          size: 12,
          color: 'text-weak',
          wrap: true,
        }),
      ])
    },
  })
  task.defer(syncRouted)
})
