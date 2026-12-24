import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import { rows } from './rows'
import { loadPermissions, type Row } from './row'
import { openCrewPanel } from './panel'

type Activity = Record<string, unknown>
type Board = { roots: Row[] }
type Snapshot = { roots: Row[]; active: Activity | null }

export default plugin.defineWindow((ctx) => {
  const layout = ctx.GetService('Layout')
  const sessions = ctx.GetService('Sessions')
  const tabs = ctx.GetService('Tabs')
  const server = ctx.GetService('Server')
  const store = ctx.GetService('Store')
  const changed = ctx.CreateSignal<[]>()
  const collapsed = new Set<string>()
  const dismissed = store.SessionValue<boolean>('panel-dismissed', false)
  let current = ''
  let snapshot: Snapshot | undefined
  let failed = false
  let generation = 0
  let scheduled: TaskHandle | undefined

  function toggle(id: string) {
    if (collapsed.has(id)) collapsed.delete(id)
    else collapsed.add(id)
    changed.Fire()
  }

  async function refresh() {
    const session = sessions.Routed()
    if (!session || session.id !== current) return
    const ticket = ++generation
    const options = { directory: session.directory, server: session.serverId, timeout: 10 }
    try {
      const board = await server.RpcAsync<{ output: Board }>('crew', 'board', { sessionID: current }, options)
      if (!board.ok || !board.json?.output?.roots) throw new Error(`Crew board unavailable (${board.status})`)
      if (ticket !== generation) return
      const roots = await loadPermissions(board.json.output.roots, async (path) => {
        const result = await server.RequestAsync<{ data: unknown[] }>('GET', path, undefined, options)
        return result.ok ? result.json?.data : null
      })
      const activity = await server.RequestAsync<{ data: Activity }>(
        'GET',
        '/api/session/active',
        undefined,
        options,
      )
      if (ticket !== generation) return
      snapshot = {
        roots,
        active: activity.ok ? (activity.json?.data ?? null) : null,
      }
      failed = false
    } catch (error) {
      if (ticket !== generation) return
      console.warn('Crew refresh failed', String(error))
      failed = true
      snapshot = undefined
    }
    changed.Fire()
  }

  function schedule() {
    if (!current || scheduled) return
    scheduled = task.delay(0.35, () => {
      scheduled = undefined
      if (layout.PanelState('board', current) === 'visible') return refresh()
    })
  }

  function select(id: string) {
    if (id !== current) {
      generation++
      current = id
      snapshot = undefined
      failed = false
      collapsed.clear()
    }
    if (id) task.defer(refresh)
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

  for (const prefix of [
    'session.created',
    'session.execution.',
    'session.idle',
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
    snapshot = undefined
    failed = true
    changed.Fire()
  })
  sessions.RoutedChanged.Connect(() => {
    select('')
    autoOpen()
  })
  sessions.Changed.Connect(autoOpen)
  ctx.AddCommand({
    id: 'open',
    title: 'Toggle Crew',
    requiresSession: true,
    slash: { name: 'crew' },
    run: () => layout.TogglePanel('board'),
  })
  ctx.AddPanel({
    id: 'board',
    title: 'Crew',
    icon: 'branch-out',
    width: 380,
    onFocus: (props) => select(props.sessionId),
    onClose: (props) => {
      dismissed.Set(props.sessionId, true)
      if (props.sessionId === current) select('')
    },
    render: (_view, props) => {
      if (props.active && props.sessionId !== current) select(props.sessionId)
      const session = sessions.Routed()
      if (!session || session.id !== props.sessionId)
        return ui.text('Open a thread to see its assignments.', { pad: 16 })
      const open = (sessionId: string) => tabs.Open({ sessionId, server: session.serverId })
      const data = current === session.id ? snapshot : undefined
      const count = data?.roots.length
      const requests = (items: Row[]): number =>
        items.reduce(
          (sum, item) => sum + (item.forms ?? 0) + (item.permissions ?? 0) + requests(item.children ?? []),
          0,
        )
      const pending = requests(data?.roots ?? [])
      const message = failed
        ? 'Crew could not reach the board. Check the plugin and retry.'
        : !data
          ? 'Reading assignments…'
          : session.agent === 'crew-lead' || session.agent === 'op-x'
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
          ui.iconButton({ icon: 'refresh', label: 'Refresh Crew', variant: 'ghost', onPress: refresh }),
        ]),
        ui.box({ h: 1, fill: 'border-weak' }),
        ui.col(
          { grow: 1, scrollY: true, px: 6, py: 6 },
          data && data.roots.length
            ? rows(data.roots, data.active, collapsed, toggle, open, props.width)
            : [ui.text(message, { pad: 12, color: failed ? 'status-danger' : 'text-weak', wrap: true })],
        ),
        ui.box({ h: 1, fill: 'border-weak' }),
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
  task.defer(autoOpen)
})
