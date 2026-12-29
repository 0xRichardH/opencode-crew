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
}

export type PendingCounts = {
  own: number
  children: number
  total: number
}

export type StatusBadge = {
  text: string
  variant: 'subtle' | 'warning' | 'accent' | 'danger'
  icon?: 'clock' | 'status-active' | 'circle-check' | 'circle-x' | 'circle-ban-sign'
  help?: string
}

export function countPending(row: Row): PendingCounts {
  const own = (row.forms ?? 0) + (row.permissions ?? 0)
  const children = (row.children ?? []).reduce((sum, child) => sum + countPending(child).total, 0)
  return { own, children, total: own + children }
}

export function totalPending(roots: Row[]): number {
  return roots.reduce((sum, row) => sum + countPending(row).total, 0)
}

export function isSubtreeActive(row: Row, active: Record<string, unknown> | null): boolean {
  if (!active || !row.directory) return false
  if (row.id in active) return true
  return (row.children ?? []).some((child) => isSubtreeActive(child, active))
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

export function sortRoots(roots: Row[], active: Record<string, unknown> | null): Row[] {
  return [...roots].sort((a, b) => {
    if (!!a.directory !== !!b.directory) return a.directory ? -1 : 1
    const ap = countPending(a).total > 0
    const bp = countPending(b).total > 0
    if (ap !== bp) return ap ? -1 : 1
    const aa = isSubtreeActive(a, active)
    const ba = isSubtreeActive(b, active)
    if (aa !== ba) return aa ? -1 : 1
    const au = ap || aa ? latestUpdated(a) : a.updated
    const bu = bp || ba ? latestUpdated(b) : b.updated
    if (au !== bu) return bu - au
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })
}

export function rowStatus(row: Row, active: Record<string, unknown> | null, folded: boolean): StatusBadge {
  if (!row.directory) return { text: 'Unknown', variant: 'subtle', help: 'Activity unavailable' }
  const pending = countPending(row)
  if (pending.own > 0 || (folded && pending.children > 0)) {
    return { text: 'Waiting', variant: 'warning', icon: 'clock' }
  }
  if (!active) return { text: 'Unknown', variant: 'subtle', help: 'Activity unavailable' }
  if (row.id in active) return { text: 'Running', variant: 'accent', icon: 'status-active' }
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

export async function loadPermissions(roots: Row[], read: (path: string) => Promise<unknown>) {
  const remote: Row[] = []
  function collect(row: Row) {
    if (row.directory && row.permissions === null) remote.push(row)
    row.children?.forEach(collect)
  }
  roots.forEach(collect)
  async function count(row: Row) {
    const requests = await read(`/api/session/${row.id}/permission`).catch(() => null)
    if (Array.isArray(requests)) row.permissions = requests.length
  }
  for (let i = 0; i < remote.length; i += 8) await Promise.all(remote.slice(i, i + 8).map(count))
  return roots
}
