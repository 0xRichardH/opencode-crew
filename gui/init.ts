import plugin from '@opencode/plugin'
import ui from '@opencode/ui'
import {
  createBriefDraft, crewHeader, projectBrief, projectVersion, readBrief, type BriefDraft, type CrewTab, type ProjectChange,
} from './header'
import type { Handoff, Project } from './project'
import { rows } from './rows'
import {
  activityMap, assignmentView, loadPermissions, sortRoots, totalPending, type Activity, type ReviewAction, type Row,
} from './row'
import { LEAD_AGENTS, openCrewPanel } from './panel'
import { registerSidebar } from './sidebar'

type BoardInput = { sessionID: string; includeOlder: true }
type Board = { roots: Row[]; project: Project | null; handoffs: Record<string, Handoff> }
type Snapshot = Board & { active: Activity }
type ProjectInput = ProjectChange & ReturnType<typeof projectVersion> & { sessionID: string }
type ProjectResult = { ok: boolean; project: Project | null; error?: string }
type Route = Pick<Session, 'id' | 'serverId' | 'directory'>

function sameRoute(route: Route | null, session: Route | null) {
  return route?.id === session?.id && route?.serverId === session?.serverId && route?.directory === session?.directory
}

const sessionKey = (route: Route) => JSON.stringify([route.serverId, route.id])

export default plugin.defineWindow((ctx) => {
  const system = ctx.GetService('System')
  const layout = ctx.GetService('Layout')
  const sessions = ctx.GetService('Sessions')
  const tabs = ctx.GetService('Tabs')
  const server = ctx.GetService('Server')
  const store = ctx.GetService('Store')
  const changed = ctx.CreateSignal<[]>()
  const sectionFolds = new Map<string, boolean>()
  const collapsedBySession = new Map<string, Set<string>>()
  const expandedBySession = new Set<string>()
  const seenReviews = store.SessionValue<Record<string, number>>('seen-reviews', {})
  const expandedReports = new Map<string, number>()
  const dismissed = store.SessionValue<boolean>('panel-dismissed', false)
  let tab: CrewTab = 'threads'
  let current: Route | null = null
  let snapshot: Snapshot | undefined
  let failed = false
  let inFlight: object | undefined
  let pendingRefresh = false
  let scheduled: TaskHandle | undefined
  let draft: BriefDraft | undefined
  let saving = false
  let reviewError: string | undefined
  let projectError: string | undefined

  function isCurrent(route: Route) {
    return current === route && sameRoute(route, sessions.Routed())
  }

  function reset(route: Route | null) {
    tab = 'threads'
    expandedReports.clear()
    reviewError = undefined
    current = route
    snapshot = undefined
    failed = false
    inFlight = undefined
    pendingRefresh = false
    scheduled?.cancel()
    scheduled = undefined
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

  function toggleReport(route: Route, ownerID: string, handoff: Handoff, unread: boolean) {
    if (!isCurrent(route) || snapshot?.handoffs[ownerID]?.updatedAt !== handoff.updatedAt) return
    if (!unread && expandedReports.get(ownerID) === handoff.updatedAt) expandedReports.delete(ownerID)
    else {
      expandedReports.set(ownerID, handoff.updatedAt)
      if (unread) {
        const seen = seenReviews.Get(route.id)
        seenReviews.Set(route.id, { ...seen, [ownerID]: Math.max(seen[ownerID] ?? 0, handoff.updatedAt) })
      }
    }
    reviewError = undefined
    changed.Fire()
  }

  async function refreshAfterSave(route: Route) {
    if (!isCurrent(route)) return
    inFlight = undefined
    await refresh()
    if (!isCurrent(route)) return
    saving = false
    changed.Fire()
  }

  async function review(route: Route, ownerID: string, handoff: Handoff, action: ReviewAction) {
    if (!isCurrent(route) || saving || snapshot?.handoffs[ownerID]?.updatedAt !== handoff.updatedAt) return
    saving = true
    reviewError = undefined
    changed.Fire()
    try {
      const { briefRevision, steeringID, updatedAt } = handoff
      const input = { sessionID: route.id, ownerID, action, briefRevision, steeringID, updatedAt }
      const result = await server.RpcAsync<{ output: { ok: boolean; error?: string } }>('crew', 'review', input,
        { directory: route.directory, server: route.serverId, timeout: 10 })
      if (!isCurrent(route)) return
      const output = result.json?.output
      if (result.ok && output?.ok) {
        expandedReports.delete(ownerID)
        const destination = action === 'close' ? 'Done' : 'Ready for review'
        sectionFolds.set(`${sessionKey(route)}:${destination}`, false)
      } else reviewError = output?.error || 'Could not update this review. Refresh and try again.'
    } catch {
      if (isCurrent(route)) reviewError = 'Could not confirm the change. Check the refreshed review.'
    } finally {
      await refreshAfterSave(route)
    }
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
      if (!board.ok || !Array.isArray(output?.roots) || !output.handoffs) {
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
      snapshot = { ...output, roots: sortRoots(loaded, active, output.handoffs), active }
      failed = false
    } catch (error) {
      if (inFlight !== run || !isCurrent(route)) return
      console.warn('Crew refresh failed', String(error))
      failed = true
      snapshot = undefined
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
      await refreshAfterSave(route)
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
      const { total: count, complete } = totalPending(snapshot.roots)
      if (!complete) return count ? `Crew (${count}+)` : 'Crew (?)'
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
      const assignments = data && assignmentView(data.roots, data.active, data.project, data.handoffs, includeOlder)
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
      const waiting = assignments?.sections.find((item) => item.name === 'Needs you')?.count
      const warnings = [pending && !pending.complete && 'Requests unknown', data && !data.active && 'Activity unknown']
        .filter(Boolean).join(' · ')
      const now = system.Now()
      seenReviews.Version()
      const seen = route ? seenReviews.Get(route.id) : {}
      const work = tab === 'threads' && route && data && assignments?.sections.length
        ? assignments.sections.map(({ name, count, rows: members, collapsed }) => {
          const id = `${sessionKey(route)}:${name}`
          const folded = sectionFolds.get(id) ?? collapsed
          const toggleSection = () => {
            if (!isCurrent(route)) return
            sectionFolds.set(id, !folded)
            changed.Fire()
          }
          const label = `${name === 'Needs you' ? 'Waiting on you' : name} · ${count}`
          return ui.col({ key: name, w: 'full', gap: 2 }, [
            ui.row({
              role: 'button', label, onPress: toggleSection,
              align: 'center', gap: 5, px: 8, py: 6, radius: 4, hover: 'surface-hover',
            }, [
              ui.text(label, { size: 13, color: 'text-weak', weight: 'medium' }),
              ui.icon(folded ? 'chevron-right' : 'chevron-down', { size: 12, color: 'icon-weak' }),
            ]),
            ...(folded ? [] : rows(members, {
              seen, expanded: expandedReports, saving,
              toggleReport: (id, handoff, unread) => toggleReport(route, id, handoff, unread),
              review: (id, handoff, action) => review(route, id, handoff, action),
              openUrl: (url) => system.OpenExternal(url),
              section: name, active: data.active, collapsed: collapsedFor(route), now,
              toggle: (id) => toggle(route, id),
              open: (sessionId) => {
                if (isCurrent(route)) tabs.Open({ sessionId, server: route.serverId })
              },
              width: props.width, project: data.project, handoffs: data.handoffs,
            })),
          ])
        }) : [ui.text(message, { pad: 12, color: boardFailed ? 'status-danger' : 'text-weak', wrap: true })]
      return ui.col({ w: 'full', h: 'full' }, [
        crewHeader(tab, (value) => {
          if (!route || !isCurrent(route)) return
          tab = value
          changed.Fire()
        }, waiting, refreshing, refresh),
        ui.box({ h: 1, fill: 'border-weak' }),
        tab === 'threads' && reviewError && ui.text(reviewError, { px: 16, pt: 8, size: 12, color: 'status-danger', wrap: true }),
        !!warnings && ui.text(warnings, { px: 16, pt: 8, size: 12, color: 'status-warning', wrap: true }),
        ui.col({ key: tab, grow: 1, scrollY: true, px: 8, py: 8, gap: 12 }, tab === 'context' && route && data
          ? [isLead || data.project ? projectBrief(session.title, data.project, {
            draft, saving, error: projectError,
            edit: () => editBrief(route), cancel: () => cancelBrief(route), save: () => saveBrief(route),
            redraw: () => changed.Fire(),
            archive: () => {
              if (!draft && data.project) {
                return updateProject(route, projectVersion(data.project), { archived: !data.project.archived })
              }
            },
          }) : ui.text('Open the lead thread to view project context.', { pad: 12, wrap: true, color: 'text-weak' })]
          : work),
        tab === 'threads' && route && olderLabel && ui.button({
          text: olderLabel, variant: 'ghost', size: 'small', onPress: () => toggleOlder(route),
        }),
      ])
    },
  })
  registerSidebar(ctx)
  task.defer(syncRouted)
})
