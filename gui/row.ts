export type Row = {
  id: string
  title: string
  directory: string
  agent: string
  outcome: string | null
  forms: number | null
  permissions: number | null
  children: Row[] | null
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
