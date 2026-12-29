import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import { rows } from './rows'
import { loadPermissions, sortRoots, totalPending, type Row } from './row'
import { LEAD_AGENTS, openCrewPanel } from './panel'

type Activity = Record<string, unknown>
type BoardInput = { sessionID: string; includeOlder?: boolean }
type Board = { roots: Row[]; olderCount?: number }
type Snapshot = { roots: Row[]; active: Activity | null; olderCount: number; includeOlder: boolean }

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
  let current = ''
  let snapshot: Snapshot | undefined
  let failed = false
  let generation = 0
  let inFlight: number | undefined
  let pendingRefresh = false
  let refreshQueued = false
  let scheduled: TaskHandle | undefined

  function collapsedFor(sessionId: string) {
    let set = collapsedBySession.get(sessionId)
    if (!set) {
      set = new Set<string>()
      collapsedBySession.set(sessionId, set)
    }
    return set
  }

  function toggle(id: string) {
    if (!current) return
    const collapsed = collapsedFor(current)
    if (collapsed.has(id)) collapsed.delete(id)
    else collapsed.add(id)
    changed.Fire()
  }

  function toggleOlder(sessionId: string) {
    if (sessionId !== current || inFlight === generation) return
    if (expandedBySession.has(sessionId)) expandedBySession.delete(sessionId)
    else expandedBySession.add(sessionId)
    return refresh()
  }

  async function refresh() {
    const session = sessions.Routed()
    if (!session || session.id !== current) return
    if (inFlight === generation) {
      pendingRefresh = true
      return
    }
    const targetId = current
    const runGen = generation
    const includeOlder = expandedBySession.has(targetId)
    const input: BoardInput = includeOlder ? { sessionID: targetId, includeOlder } : { sessionID: targetId }
    inFlight = runGen
    pendingRefresh = false
    changed.Fire()
    const options = { directory: session.directory, server: session.serverId, timeout: 10 }
    try {
      const board = await server.RpcAsync<{ output: Board }, BoardInput>('crew', 'board', input, options)
      if (!board.ok || !board.json?.output?.roots) throw new Error(`Crew board unavailable (${board.status})`)
      if (runGen !== generation || targetId !== current) return
      const { roots, olderCount } = board.json.output
      const loaded = await loadPermissions(roots, async (path) => {
        const result = await server.RequestAsync<{ data: unknown[] }>('GET', path, undefined, options)
        return result.ok ? result.json?.data : null
      })
      const activity = await server.RequestAsync<{ data: Activity }>(
        'GET',
        '/api/session/active',
        undefined,
        options,
      )
      if (runGen !== generation || targetId !== current) return
      const active = activity.ok ? (activity.json?.data ?? null) : null
      snapshot = {
        roots: sortRoots(loaded, active),
        active,
        olderCount: olderCount ?? 0,
        includeOlder,
      }
      failed = false
    } catch (error) {
      if (runGen !== generation || targetId !== current) return
      console.warn('Crew refresh failed', String(error))
      failed = true
      snapshot = undefined
    } finally {
      if (inFlight === runGen) {
        inFlight = undefined
        changed.Fire()
        if (pendingRefresh && current === targetId && layout.PanelState('board', current) === 'visible') {
          pendingRefresh = false
          task.defer(refresh)
        }
      }
    }
  }

  function schedule() {
    if (!current) return
    if (inFlight === generation) {
      pendingRefresh = true
      return
    }
    if (scheduled) return
    scheduled = task.delay(0.35, () => {
      scheduled = undefined
      if (layout.PanelState('board', current) === 'visible') return refresh()
    })
  }

  function select(id: string) {
    if (id !== current) {
      generation++
      inFlight = undefined
      pendingRefresh = false
      current = id
      snapshot = undefined
      failed = false
      changed.Fire()
    }
    if (id && !refreshQueued) {
      refreshQueued = true
      task.defer(() => {
        refreshQueued = false
        void refresh()
      })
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
  ]) {
    server.OnEvent(prefix).Connect(schedule)
  }
  server.Connected.Connect((connected) => {
    if (connected) return schedule()
    generation++
    inFlight = undefined
    pendingRefresh = false
    snapshot = undefined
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
      if (sessionId !== current || !snapshot) return 'Crew'
      const count = totalPending(snapshot.roots)
      return count > 0 ? `Crew (${count})` : 'Crew'
    },
    icon: 'branch-out',
    width: 380,
    onFocus: (props) => select(props.sessionId),
    onClose: (props) => {
      dismissed.Set(props.sessionId, true)
      if (props.sessionId === current) select('')
    },
    render: (_view, props) => {
      const session = sessions.Routed()
      if (!session || session.id !== props.sessionId)
        return ui.text('Open a thread to see its assignments.', { pad: 16 })
      const open = (sessionId: string) => tabs.Open({ sessionId, server: session.serverId })
      const data = current === session.id ? snapshot : undefined
      const olderCount = data?.olderCount ?? 0
      const count = data ? data.roots.length + olderCount : undefined
      const includeOlder = data?.includeOlder ?? expandedBySession.has(session.id)
      const olderLabel = includeOlder ? 'Hide older' : olderCount > 0 ? `Show ${olderCount} older` : undefined
      const pending = totalPending(data?.roots ?? [])
      const refreshing = inFlight !== undefined && current === session.id
      const message = failed
        ? 'Crew could not reach the board. Check the plugin and retry.'
        : !data
          ? 'Reading assignments…'
          : session.agent && LEAD_AGENTS.has(session.agent)
            ? 'No dispatches recorded yet. Crew tracks new assignments from this thread after installation. Reusing an older session does not add it.'
            : 'Open the lead thread that dispatched the work.'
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
            disabled: refreshing,
            opacity: refreshing ? 0.5 : 1,
            onPress: refresh,
          }),
        ]),
        ui.box({ h: 1, fill: 'border-weak' }),
        ui.col(
          { grow: 1, scrollY: true, px: 6, py: 6 },
          data && data.roots.length
            ? rows(data.roots, data.active, collapsedFor(session.id), toggle, open, props.width)
            : [ui.text(message, { pad: 12, color: failed ? 'status-danger' : 'text-weak', wrap: true })],
        ),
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
        ui.text('Run status only. Open a session to review requests.', {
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
