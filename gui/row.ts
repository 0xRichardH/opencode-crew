import type { Handoff, Project } from './project'

export type Row = {
  id: string
  title: string
  directory: string
  agent: string
  outcome: string | null
  forms: number | null
  permissions: number | null
  updated: number
  children: Row[] | null
  childrenIncomplete?: boolean
}

export type PendingCounts = {
  own: number
  children: number
  total: number
  complete: boolean
}

export type StatusBadge = {
  text: string
  variant: 'subtle' | 'warning' | 'accent' | 'danger'
  icon?: 'clock' | 'status-active' | 'circle-check' | 'circle-x' | 'circle-ban-sign'
  help?: string
}

export function countPending(row: Row): PendingCounts {
  const own = (row.forms ?? 0) + (row.permissions ?? 0)
  const children = totalPending(row.children ?? [])
  const complete = Boolean(row.directory) && row.forms !== null && row.permissions !== null &&
    row.children !== null && !row.childrenIncomplete && children.complete
  return { own, children: children.total, total: own + children.total, complete }
}

export function totalPending(roots: Row[]): Pick<PendingCounts, 'total' | 'complete'> {
  let total = 0
  let complete = true
  for (const row of roots) {
    const counts = countPending(row)
    total += counts.total
    complete &&= counts.complete
  }
  return { total, complete }
}

export type Activity = Record<string, unknown> | null

export function activityMap(value: unknown): Activity {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

export function rowActivity(row: Row, active: Activity, folded: boolean): 'Running' | 'Unknown' | 'Idle' {
  if (!active) return 'Unknown'
  if (Object.hasOwn(active, row.id)) return 'Running'
  if (!folded) return row.directory ? 'Idle' : 'Unknown'
  if (!row.children) return 'Unknown'
  let state: 'Unknown' | 'Idle' = row.directory && !row.childrenIncomplete ? 'Idle' : 'Unknown'
  for (const child of row.children) {
    const activity = rowActivity(child, active, true)
    if (activity === 'Running') return activity
    if (activity === 'Unknown') state = activity
  }
  return state
}

export function isSubtreeActive(row: Row, active: Activity): boolean {
  return rowActivity(row, active, true) === 'Running'
}

export function latestUpdated(row: Row): number {
  if (!row.directory) return 0
  let latest = row.updated
  for (const child of row.children ?? []) {
    const childUpdated = latestUpdated(child)
    if (childUpdated > latest) latest = childUpdated
  }
  return latest
}

export function sortRoots(roots: Row[], active: Activity, handoffs: Record<string, Handoff> = {}): Row[] {
  return [...roots].sort((a, b) => {
    if (!!a.directory !== !!b.directory) return a.directory ? -1 : 1
    const ap = countPending(a).total > 0
    const bp = countPending(b).total > 0
    if (ap !== bp) return ap ? -1 : 1
    const aa = isSubtreeActive(a, active)
    const ba = isSubtreeActive(b, active)
    if (aa !== ba) return aa ? -1 : 1
    const au = ap || aa ? latestUpdated(a) : Math.max(a.updated, handoffs[a.id]?.updatedAt ?? 0)
    const bu = bp || ba ? latestUpdated(b) : Math.max(b.updated, handoffs[b.id]?.updatedAt ?? 0)
    if (au !== bu) return bu - au
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

const groupNames = ['Needs you', 'Ready for review', 'Working', 'Done', 'Unknown'] as const
export type Group = typeof groupNames[number]

export function currentHandoff(handoff: Handoff | undefined, project: Project | null) {
  return handoff?.briefRevision === project?.revision ? handoff : undefined
}

export function group(
  row: Row,
  active: Activity,
  project: Project | null,
  handoffs: Record<string, Handoff>,
): Group {
  const pending = countPending(row)
  const handoff = currentHandoff(handoffs[row.id], project)
  const disposition = handoff?.reviewState
  const done = disposition === 'verified' || disposition === 'closed' || disposition === 'cancelled'
  const blocker = done ? null : handoff?.blocker
  if (pending.total > 0 || blocker === 'human') return 'Needs you'

  const activity = rowActivity(row, active, true)
  if (activity === 'Running' ||
    (handoff?.nextAction && (disposition === 'working' || blocker === 'external'))) return 'Working'
  if (activity === 'Unknown' || !pending.complete || blocker) return 'Unknown'
  if (disposition === 'review') return 'Ready for review'
  return done ? 'Done' : 'Unknown'
}

export type ReviewAction = 'close' | 'reopen'

function requestOwner(row: Row): string | undefined {
  if (row.forms || row.permissions) return row.id
  for (const child of row.children ?? []) {
    const id = requestOwner(child)
    if (id) return id
  }
}

export function rowAction(row: Row, section: Group, handoff: Handoff | undefined, seen: number):
  { sessionID: string } | { unread: boolean; action?: ReviewAction } {
  const sessionID = requestOwner(row)
  if (sessionID) return { sessionID }
  if (!handoff || section === 'Needs you' || section === 'Unknown') return { sessionID: row.id }
  const review = section === 'Ready for review' && handoff.reviewState === 'review'
  const done = section === 'Done' && (handoff.reviewState === 'closed' || handoff.reviewState === 'verified')
  return {
    unread: review && handoff.updatedAt > seen,
    action: review ? 'close' : done && handoff.summary && !handoff.blocker ? 'reopen' : undefined,
  }
}

export function assignmentView(
  roots: Row[],
  active: Activity,
  project: Project | null,
  handoffs: Record<string, Handoff>,
  includeOlder: boolean,
) {
  let idle = 0
  let olderCount = 0
  const assignments = roots.map((row) => {
    const name = group(row, active, project, handoffs)
    const quiet = (name === 'Done' || name === 'Unknown') && countPending(row).complete && active !== null
    const older = quiet && ++idle > 8
    if (older) olderCount++
    return { row, name, visible: includeOlder || !older }
  })
  const sections = groupNames.flatMap((name) => {
    const members = assignments.filter((assignment) => assignment.name === name)
    if (!members.length) return []
    const rows = members.filter((member) => member.visible).map((member) => member.row)
    const collapsed = name === 'Done' ||
      (name === 'Unknown' && active !== null && rows.every((row) => countPending(row).complete))
    return [{ name, count: members.length, rows, collapsed }]
  })
  return { sections, olderCount }
}

export function rowStatus(row: Row, active: Activity, folded: boolean): StatusBadge {
  const pending = countPending(row)
  if (pending.own > 0 || (folded && pending.children > 0)) {
    return { text: 'Waiting', variant: 'warning', icon: 'clock' }
  }
  const activity = rowActivity(row, active, folded)
  if (activity === 'Running') return { text: activity, variant: 'accent', icon: 'status-active' }
  if (activity === 'Unknown') return { text: activity, variant: 'subtle', help: 'Activity unavailable' }
  switch (row.outcome) {
    case 'succeeded':
      return { text: 'Run succeeded', variant: 'subtle', icon: 'circle-check' }
    case 'failed':
      return { text: 'Run failed', variant: 'danger', icon: 'circle-x' }
    case 'interrupted':
      return { text: 'Interrupted', variant: 'warning', icon: 'circle-ban-sign' }
    default:
      return { text: 'Idle', variant: 'subtle', help: 'No recorded outcome' }
  }
}

export async function loadPermissions(roots: Row[], read: (path: string, directory: string) => Promise<unknown>) {
  const remote: Row[] = []
  function collect(row: Row) {
    if (row.directory && row.permissions === null) remote.push(row)
    row.children?.forEach(collect)
  }
  roots.forEach(collect)
  async function count(row: Row) {
    const requests = await read(`/api/session/${row.id}/permission`, row.directory).catch(() => null)
    if (Array.isArray(requests)) row.permissions = requests.length
  }
  for (let i = 0; i < remote.length; i += 8) await Promise.all(remote.slice(i, i + 8).map(count))
  return roots
}
