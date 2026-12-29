import ui from '@opencode/ui'
import type { Project, Handoff } from './project'
import { activityMap, countPending, group, loadPermissions, type Row } from './row'
import { LEAD_AGENTS } from './panel'

type Route = { server: string; directory: string; archived: boolean; after?: string }
type Item = { sessionID: string; project: Project; available: boolean }
type Page = { items: Item[]; next?: string }
type Board = { roots: Row[]; project: Project; handoffs: Record<string, Handoff> }
type Summary = Item & { counts?: Record<ReturnType<typeof group>, number>; warning?: string }

export function registerSidebar(ctx: WindowContext) {
  const server = ctx.GetService('Server')
  const tabs = ctx.GetService('Tabs')
  const changed = ctx.CreateSignal<[]>()
  let route: Route | undefined
  let items: Summary[] | undefined
  let error: string | undefined
  let next: string | undefined
  let scheduled: TaskHandle | undefined
  let loading: Route | undefined
  let dirty = false

  async function read<T>(target: Route, path: string) {
    const response = await server.RequestAsync<{ data: T }>('GET', path, undefined, target)
    return response.ok ? response.json?.data ?? null : null
  }

  async function summarize(target: Route, item: Item, active: Record<string, unknown> | null): Promise<Summary> {
    if (!item.available) return item
    try {
      const input = { sessionID: item.sessionID, includeOlder: true }
      const result = await server.RpcAsync<{ output: Board }>('crew', 'board', input, target)
      const board = result.json?.output
      if (!result.ok || !board?.project || !Array.isArray(board.roots)) throw new Error()
      if (target !== route) return item
      const roots = await loadPermissions(board.roots, (path, directory) => read({ ...target, directory }, path))
      const counts = { 'Needs you': 0, Working: 0, 'Ready for review': 0, Unknown: 0, Done: 0 }
      let incomplete = false
      for (const row of roots) {
        counts[group(row, active, board.project, board.handoffs)]++
        if (!countPending(row).complete) incomplete = true
      }
      return {
        ...item,
        counts,
        warning: [incomplete && 'Requests unknown', !active && 'Activity unknown'].filter(Boolean).join(' · '),
      }
    } catch {
      return { ...item, warning: 'Counts unavailable' }
    }
  }

  async function refresh(target: Route) {
    if (target !== route) return
    if (loading === target) {
      dirty = true
      return
    }
    loading = target
    dirty = false
    try {
      const { server: serverId, directory, archived, after } = target
      const options = { server: serverId, directory }
      const [activity, result] = await Promise.all([
        read<unknown>(target, '/api/session/active').catch(() => null),
        server.RpcAsync<{ output: Page }>('crew', 'projects', { directory, archived, after }, options),
      ])
      if (route !== target) return
      const page = result.json?.output
      if (!result.ok || !Array.isArray(page?.items)) throw new Error()
      const active = activityMap(activity)
      const rows = await Promise.all(page.items.map((item) => summarize(target, item, active)))
      if (route !== target) return
      next = page.next
      items = rows
      error = undefined
    } catch {
      if (route !== target) return
      items = []
      error = 'Projects unavailable. Refresh to retry.'
    } finally {
      if (loading === target) {
        loading = undefined
        changed.Fire()
        if (dirty) schedule()
      }
    }
  }

  function schedule() {
    const target = route
    if (!target || scheduled) return
    scheduled = task.delay(0.35, () => {
      scheduled = undefined
      return refresh(target)
    })
  }

  function select(target?: Route) {
    scheduled?.cancel()
    scheduled = undefined
    route = target
    next = undefined
    items = undefined
    error = undefined
    if (target) task.defer(() => refresh(target))
  }

  async function open(target: Route, item: Item) {
    const sessionId = item.sessionID
    if (!sessionId || !item.available || route !== target) return
    const lead = await read<{ id: string; agent: string; location: { directory: string } }>(
      target, `/api/session/${sessionId}`,
    ).catch(() => null)
    if (route !== target) return
    if (lead?.id === sessionId && LEAD_AGENTS.has(lead.agent) && lead.location?.directory === target.directory) {
      tabs.Open({ server: target.server, sessionId })
    } else {
      await refresh(target)
    }
  }

  async function unarchive(target: Route, item: Item) {
    if (route !== target) return
    const { revision, updatedAt } = item.project
    const input = { sessionID: item.sessionID, revision, updatedAt, archived: false }
    const response = await server.RpcAsync<{ output: { ok: boolean } }>('crew', 'project', input, target).catch(() => null)
    if (route !== target) return
    if (response?.ok && response.json?.output?.ok) return refresh(target)
    error = 'Could not unarchive. Refresh and try again.'
    changed.Fire()
  }

  for (const prefix of ['session.created', 'session.execution.', 'session.idle', 'session.deleted', 'session.moved',
    'session.renamed', 'session.archived', 'session.unarchived', 'permission.', 'form.', 'rpc.crew.']) {
    server.OnEvent(prefix).Connect(schedule)
  }
  server.Connected.Connect(schedule)
  ctx.AddSlot({
    id: 'projects',
    at: 'sidebar.section',
    render(_view, { server, directory }) {
      changed.Version()
      if (!server || !directory) {
        if (route) select()
        return ui.text('Crew Projects unavailable', { px: 10, size: 12, color: 'text-weak' })
      }
      if (route?.server !== server || route.directory !== directory) select({ server, directory, archived: false })
      const target = route!
      return ui.col({ w: 'full', px: 8, py: 4, gap: 4 }, [
        ui.row({ w: 'full', align: 'center', gap: 3 }, [
          ui.text('Crew Projects', { grow: 1, size: 13, weight: 'semibold' }),
          ui.button({ text: target.archived ? 'Active' : 'Archived', size: 'small', variant: 'ghost', onPress: () => {
            select({ server, directory, archived: !target.archived })
            changed.Fire()
          } }),
          ui.iconButton({ icon: 'refresh', label: 'Refresh projects', size: 'small', variant: 'ghost', onPress: () => refresh(target) }),
        ]),
        error && ui.text(error, { size: 12, wrap: true, color: 'status-danger' }),
        !error && !items?.length && ui.text(items ? 'No projects' : 'Reading projects…', { size: 12, color: 'text-weak' }),
        ...(items ?? []).map((item) => ui.col({ key: item.sessionID, gap: 2, w: 'full' }, [
          ui.col({ role: 'button', label: item.project.title, radius: 5, hover: 'surface-hover', pad: 4,
            onPress: item.available ? () => open(target, item) : undefined }, [
            ui.row({ w: 'full', gap: 4, align: 'center' }, [
              ui.text(item.project.title, { grow: 1, minW: 0, truncate: true, size: 13, weight: 'medium', help: item.sessionID }),
              !!item.counts?.Working && ui.badge({
                text: `Working ${item.counts.Working}`, icon: 'status-active', variant: 'accent',
              }),
            ]),
            item.counts && ui.text([
              `Needs you ${item.counts['Needs you']}`,
              ...(item.counts.Working ? [] : ['Working 0']),
              `Review ${item.counts['Ready for review']}`,
              `Unknown ${item.counts.Unknown}`,
            ].join(' · '), { size: 11, wrap: true, color: 'text-weak' }),
            (!item.available || item.warning) && ui.text(item.warning || 'Unavailable', { size: 11, wrap: true, color: 'status-warning' }),
          ]),
          target.archived && item.available && ui.button({ text: 'Unarchive', variant: 'ghost', size: 'small', onPress: () => unarchive(target, item) }),
        ])),
        (target.after || next) && ui.row({ gap: 4 }, [
          target.after && ui.button({ text: 'First page', variant: 'ghost', size: 'small', onPress: () => {
            select({ ...target, after: undefined })
            changed.Fire()
          } }),
          next && ui.button({ text: 'Next page', variant: 'ghost', size: 'small', onPress: () => {
            select({ ...target, after: next })
            changed.Fire()
          } }),
        ]),
      ])
    },
  })
}
