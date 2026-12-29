import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import { decisionCard } from './decision-cards'
import { canRetry, matchesDecision, type Decision, type DecisionInteraction, type DecisionSelection } from './decision'
import {
  createBriefDraft, crewHeader, projectBrief, projectVersion, readBrief, type BriefDraft, type ProjectChange,
} from './header'
import type { Handoff, Project } from './project'
import { rows } from './rows'
import { activityMap, assignmentView, loadPermissions, sortRoots, totalPending, type Activity, type Row } from './row'
import { LEAD_AGENTS, openCrewPanel } from './panel'
import { registerSidebar } from './sidebar'

type BoardInput = { sessionID: string; includeOlder: true }
type Board = { roots: Row[]; decisions: Decision[]; project: Project | null; handoffs: Record<string, Handoff> }
type Snapshot = Board & { active: Activity; inbox: Decision[]; delivery: Decision[] }
type ProjectInput = ProjectChange & ReturnType<typeof projectVersion> & { sessionID: string }
type ProjectResult = { ok: boolean; project: Project | null; error?: string }
type Route = Pick<Session, 'id' | 'serverId' | 'directory'>

function sameRoute(route: Route | null, session: Route | null) {
  return route?.id === session?.id && route?.serverId === session?.serverId && route?.directory === session?.directory
}

const sessionKey = (route: Route) => JSON.stringify([route.serverId, route.id])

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
  let draft: BriefDraft | undefined
  let saving = false
  let projectError: string | undefined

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
    draft = undefined
    saving = false
    projectError = undefined
  }

  function collapsedFor(route: Route) {
    const key = sessionKey(route)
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

  function toggleOlder(route: Route) {
    if (!isCurrent(route)) return
    const key = sessionKey(route)
    if (expandedBySession.has(key)) expandedBySession.delete(key)
    else expandedBySession.add(key)
    changed.Fire()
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
    const input: BoardInput = { sessionID: route.id, includeOlder: true }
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
      const [loaded, activity] = await Promise.all([
        loadPermissions(output.roots, async (path, directory) => {
          const result = await server.RequestAsync<{ data: unknown[] }>('GET', path, undefined, { ...options, directory })
          return result.ok ? result.json?.data : null
        }),
        server.RequestAsync<{ data: Record<string, unknown> }>('GET', '/api/session/active', undefined, options)
          .catch(() => null),
      ])
      if (inFlight !== run || !isCurrent(route)) return
      const active = activityMap(activity?.ok ? activity.json?.data : null)
      const decisions = output.decisions.filter((decision) => decision.sessionID === route.id)
      snapshot = {
        ...output,
        roots: sortRoots(loaded, active),
        active,
        decisions,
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
    if (!isCurrent(current)) return syncRouted()
    if (inFlight) {
      pendingRefresh = true
      return
    }
    queueRefresh(current, true)
  }

  function select(id: string) {
    const session = sessions.Routed()
    if (id && session?.id !== id) return
    const route = id && session ? { id: session.id, serverId: session.serverId, directory: session.directory } : null
    if (!sameRoute(current, route)) {
      reset(route)
      changed.Fire()
    }
    if (current) queueRefresh(current, false)
  }

  function editBrief(route: Route) {
    if (!isCurrent(route) || !snapshot || saving || draft) return
    draft = createBriefDraft(snapshot.project, (text) => ctx.CreateEditor(text))
    projectError = undefined
    changed.Fire()
  }

  function cancelBrief(route: Route) {
    if (!isCurrent(route) || saving) return
    draft = undefined
    projectError = undefined
    changed.Fire()
  }

  async function updateProject(route: Route, version: ReturnType<typeof projectVersion>, change: ProjectChange) {
    if (!isCurrent(route) || !snapshot || saving) return
    saving = true
    projectError = undefined
    changed.Fire()
    try {
      const { revision, updatedAt } = version
      const input = { sessionID: route.id, revision, updatedAt, ...change }
      const result = await server.RpcAsync<{ output: ProjectResult }, ProjectInput>('crew', 'project', input,
        { directory: route.directory, server: route.serverId, timeout: 10 })
      if (!isCurrent(route)) return
      const output = result.json?.output
      if (result.ok && output && snapshot && (output.ok || output.project)) {
        snapshot = { ...snapshot, project: output.project }
      }
      if (result.ok && output?.ok) draft = undefined
      else projectError = output?.error || 'Crew could not save the project.'
    } catch {
      if (isCurrent(route)) projectError = 'Crew could not confirm the save. Check the refreshed brief.'
    } finally {
      if (isCurrent(route)) {
        inFlight = undefined
        await refresh()
        if (isCurrent(route)) {
          saving = false
          changed.Fire()
        }
      }
    }
  }

  function saveBrief(route: Route) {
    if (!isCurrent(route) || !draft || !snapshot || saving) return
    const version = projectVersion(snapshot.project)
    if (version.revision !== draft.revision || version.updatedAt !== draft.updatedAt) return
    const brief = readBrief(draft)
    if (brief) return updateProject(route, version, brief)
    projectError = 'Give each pin a label and a path or URL.'
    changed.Fire()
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
    'rpc.crew.',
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
      const pending = totalPending(snapshot.roots)
      const count = pending.total + snapshot.inbox.length
      if (!pending.complete) return count ? `Crew (${count}+)` : 'Crew (?)'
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
      changed.Version()
      const session = sessions.Routed()
      if (!session || session.id !== props.sessionId)
        return ui.text('Open a thread to see its assignments.', { pad: 16 })
      const route = sameRoute(current, session) ? current : null
      const data = route ? snapshot : undefined
      const includeOlder = route ? expandedBySession.has(sessionKey(route)) : false
      const assignments = data && assignmentView(data.roots, data.active, data.decisions, data.project, data.handoffs, includeOlder)
      const olderCount = assignments?.olderCount ?? 0
      const olderLabel = includeOlder ? 'Hide older' : olderCount > 0 ? `Show ${olderCount} older` : undefined
      const pending = data && totalPending(data.roots)
      const refreshing = !!route && inFlight !== undefined
      const boardFailed = route && failed
      const isLead = !!session.agent && LEAD_AGENTS.has(session.agent)
      const message = boardFailed
        ? 'Crew could not reach the board. Check the plugin and retry.'
        : !data
          ? 'Reading assignments…'
          : isLead
            ? 'No dispatches recorded yet.'
            : 'Open the lead thread that dispatched the work.'
      const section = (name: string, count: number) => ui.row({ px: 8, py: 4, gap: 6, align: 'center' }, [
        ui.text(name, { weight: 'semibold', size: 13, color: 'text-strong' }),
        ui.badge({ text: String(count), variant: name === 'Needs you' ? 'warning' : 'subtle' }),
      ])
      const work = route && data?.roots.length && assignments
        ? assignments.sections.filter((item) => item.count > 0).map((item) => ui.col({ key: item.name, gap: 2 }, [
          section(item.name, item.count),
          ...rows(item.rows, {
            active: data.active,
            collapsed: collapsedFor(route),
            toggle: (id) => toggle(route, id),
            open: (sessionId) => {
              if (isCurrent(route)) tabs.Open({ sessionId, server: route.serverId })
            },
            width: props.width,
            project: data.project,
            handoffs: data.handoffs,
          }),
        ])) : [ui.text(message, { pad: 12, color: boardFailed ? 'status-danger' : 'text-weak', wrap: true })]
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
        crewHeader(data?.project?.title || session.title, data?.roots.length, pending, refreshing, refresh),
        ui.box({ h: 1, fill: 'border-weak' }),
        ui.col({ grow: 1, scrollY: true, px: 6, py: 6 }, [
          route && data && (isLead || data.project) && projectBrief(data.project, {
            draft, saving, error: projectError,
            edit: () => editBrief(route), cancel: () => cancelBrief(route), save: () => saveBrief(route),
            redraw: () => changed.Fire(),
            archive: () => {
              if (!draft && data.project) {
                return updateProject(route, projectVersion(data.project), { archived: !data.project.archived })
              }
            },
          }),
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
          ]),
          ...work,
        ]),
        ui.box({ h: 1, fill: 'border-weak' }),
        route && olderLabel &&
          ui.row({ px: 8, pt: 4 }, [
            ui.button({
              text: olderLabel,
              variant: 'ghost',
              size: 'small',
              onPress: () => toggleOlder(route),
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
  registerSidebar(ctx)
  task.defer(syncRouted)
})
