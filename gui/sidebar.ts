import ui from '@opencode/ui'
import type { Project, Handoff } from './project'
import { activityMap, countPending, group, loadPermissions, type Row } from './row'
import { LEAD_AGENTS } from './panel'

type Route = { server: string; directory: string; archived: boolean; after?: string }
type Item = { sessionID: string; project: Project; available: boolean }
type Page = { items: Item[]; next?: string }
type Board = { roots: Row[]; project: Project; handoffs: Record<string, Handoff> }
type Summary = Item & { counts?: Record<ReturnType<typeof group>, number>; warning?: string }
type Listing = {
  route: Route
  items?: Summary[]
  error?: string
  next?: string
  scheduled?: TaskHandle
  loading?: boolean
  dirty?: boolean
}

function countIndicator(label: string, icon: IconName, color: ui.Color, count: number) {
  return ui.row({ align: 'center', gap: 2, help: label }, [
    ui.icon(icon, { size: 12, color }),
    ui.text(String(count), { size: 11, tabular: true, color }),
  ])
}

export function registerSidebar(ctx: WindowContext) {
  const server = ctx.GetService('Server')
  const tabs = ctx.GetService('Tabs')
  const changed = ctx.CreateSignal<[]>()
  let activeList: Listing | undefined
  let archiveList: Listing | undefined

  function isCurrent(list: Listing) {
    return list === (list.route.archived ? archiveList : activeList)
  }

  async function read<T>(target: Route, path: string) {
    const response = await server.RequestAsync<{ data: T }>('GET', path, undefined, target)
    return response.ok ? response.json?.data ?? null : null
  }

  async function summarize(list: Listing, item: Item, active: Record<string, unknown> | null): Promise<Summary> {
    if (!item.available) return item
    const target = list.route
    try {
      const input = { sessionID: item.sessionID, includeOlder: true }
      const result = await server.RpcAsync<{ output: Board }>('crew', 'board', input, target)
      const board = result.json?.output
      if (!result.ok || !board?.project || !Array.isArray(board.roots)) throw new Error()
      if (!isCurrent(list)) return item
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

  async function refresh(list: Listing) {
    if (!isCurrent(list)) return
    if (list.loading) {
      list.dirty = true
      return
    }
    list.loading = true
    list.dirty = false
    try {
      const target = list.route
      const { server: serverId, directory, archived, after } = target
      const options = { server: serverId, directory }
      const [activity, result] = await Promise.all([
        read<unknown>(target, '/api/session/active').catch(() => null),
        server.RpcAsync<{ output: Page }>('crew', 'projects', { directory, archived, after }, options),
      ])
      if (!isCurrent(list)) return
      const page = result.json?.output
      if (!result.ok || !Array.isArray(page?.items)) throw new Error()
      const active = activityMap(activity)
      const rows = await Promise.all(page.items.map((item) => summarize(list, item, active)))
      if (!isCurrent(list)) return
      list.next = page.next
      list.items = rows
      list.error = undefined
    } catch {
      if (!isCurrent(list)) return
      list.next = undefined
      list.items = []
      list.error = list.route.archived ? 'Archive unavailable. Refresh to retry.' : 'Projects unavailable. Refresh to retry.'
    } finally {
      list.loading = false
      if (isCurrent(list)) {
        changed.Fire()
        if (list.dirty) scheduleList(list)
      }
    }
  }

  function scheduleList(list?: Listing) {
    if (!list || list.scheduled) return
    list.scheduled = task.delay(0.35, () => {
      list.scheduled = undefined
      return refresh(list)
    })
  }

  function schedule() {
    scheduleList(activeList)
    scheduleList(archiveList)
  }

  function closeArchive() {
    archiveList?.scheduled?.cancel()
    archiveList = undefined
  }

  function select(route: Route) {
    const list: Listing = { route }
    if (route.archived) {
      closeArchive()
      archiveList = list
    } else {
      activeList?.scheduled?.cancel()
      activeList = list
    }
    task.defer(() => refresh(list))
  }

  function page(list: Listing, after?: string) {
    if (!isCurrent(list)) return
    select({ ...list.route, after })
    changed.Fire()
  }

  function refreshVisible() {
    return Promise.all([activeList && refresh(activeList), archiveList && refresh(archiveList)])
  }

  async function open(list: Listing, item: Item) {
    const target = list.route
    const sessionId = item.sessionID
    if (!sessionId || !item.available || !isCurrent(list)) return
    const lead = await read<{ id: string; agent: string; location: { directory: string } }>(
      target, `/api/session/${sessionId}`,
    ).catch(() => null)
    if (!isCurrent(list)) return
    if (lead?.id === sessionId && LEAD_AGENTS.has(lead.agent) && lead.location?.directory === target.directory) {
      tabs.Open({ server: target.server, sessionId })
    } else {
      await refresh(list)
    }
  }

  async function unarchive(list: Listing, item: Item) {
    if (!isCurrent(list)) return
    const { revision, updatedAt } = item.project
    const input = { sessionID: item.sessionID, revision, updatedAt, archived: false }
    const response = await server.RpcAsync<{ output: { ok: boolean } }>('crew', 'project', input, list.route).catch(() => null)
    if (!isCurrent(list)) return
    if (response?.ok && response.json?.output?.ok) return refreshVisible()
    list.error = 'Could not unarchive. Refresh and try again.'
    changed.Fire()
  }

  function projectRow(list: Listing, item: Summary) {
    const title = item.project.title
    const needsYou = item.counts?.['Needs you'] ?? 0
    const working = item.counts?.Working ?? 0
    const needsYouLabel = needsYou > 0 ? `Needs you ${needsYou}` : ''
    const workingLabel = working > 0 ? `Working ${working}` : ''
    const warning = item.available ? item.warning : 'Unavailable'
    const label = [title, needsYouLabel, workingLabel, warning].filter(Boolean).join(', ')
    const canUnarchive = list.route.archived && item.available
    const row = ui.row({
      key: item.sessionID, w: canUnarchive ? undefined : 'full', grow: canUnarchive ? 1 : undefined, minW: 0,
      align: 'center', gap: 5, px: 5, py: 4, radius: 4,
      role: item.available ? 'button' : undefined, label,
      hover: item.available ? 'surface-hover' : undefined,
      onPress: item.available ? () => open(list, item) : undefined,
    }, [
      ui.text(title, { grow: 1, minW: 0, shrink: true, truncate: true, size: 13, help: `${title}\n${item.sessionID}`,
        color: item.available ? 'text-base' : 'text-weak' }),
      !!needsYouLabel && countIndicator(needsYouLabel, 'clock', 'status-warning', needsYou),
      !!workingLabel && countIndicator(workingLabel, 'status-active', 'status-info', working),
      !!warning && ui.icon('warning', { size: 12, color: 'status-warning', role: 'img', label: warning, help: warning }),
    ])
    return canUnarchive ? ui.row({ key: item.sessionID, w: 'full', align: 'center', gap: 3 }, [
      row,
      ui.iconButton({
        icon: 'arrow-up', label: `Unarchive ${title}`, help: 'Unarchive', variant: 'ghost', size: 'small',
        onPress: () => unarchive(list, item),
      }),
    ]) : row
  }

  function renderList(list: Listing) {
    const { route, items, next, error } = list
    const empty = route.archived ? 'No archived projects' : 'No projects'
    const reading = route.archived ? 'Reading archive…' : 'Reading projects…'
    return ui.col({ w: 'full', gap: 2 }, [
      error && ui.text(error, { px: 5, size: 12, wrap: true, color: 'status-danger' }),
      !error && !items?.length && ui.text(items ? empty : reading, { px: 5, size: 12, color: 'text-weak' }),
      ...(items ?? []).map((item) => projectRow(list, item)),
      (route.after || next) && ui.row({ gap: 4 }, [
        route.after && ui.button({ text: 'First page', variant: 'ghost', size: 'small', onPress: () => page(list) }),
        next && ui.button({ text: 'Next page', variant: 'ghost', size: 'small', onPress: () => page(list, next) }),
      ]),
    ])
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
        activeList?.scheduled?.cancel()
        activeList = undefined
        closeArchive()
        return ui.text('Projects unavailable', { px: 10, size: 12, color: 'text-weak' })
      }
      if (activeList?.route.server !== server || activeList.route.directory !== directory) {
        closeArchive()
        select({ server, directory, archived: false })
      }
      const list = activeList!
      return ui.col({ w: 'full', px: 8, py: 4, gap: 3 }, [
        ui.row({ w: 'full', align: 'center', pl: 5 }, [
          ui.text('Projects', { grow: 1, size: 12, weight: 'medium', color: 'text-weak' }),
          ui.iconButton({ icon: 'refresh', label: 'Refresh projects', size: 'small', variant: 'ghost',
            onPress: () => isCurrent(list) && refreshVisible() }),
        ]),
        renderList(list),
        ui.collapsible({
          title: 'Archive', icon: 'archive', arrow: 'end', size: 'small', ghost: true, w: 'full', mt: 4,
          open: !!archiveList,
          onToggle: ({ open }) => {
            if (!isCurrent(list) || open === undefined || open === !!archiveList) return
            if (open) select({ server, directory, archived: true, after: undefined })
            else closeArchive()
            changed.Fire()
          },
        }, archiveList ? [renderList(archiveList)] : []),
      ])
    },
  })
}
