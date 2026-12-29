import { Plugin, Rpc } from '@opencode/plugin'
import { projectMethod, projectsMethod, registerProjects, reviewMethod } from './projects.ts'
import { registerRoles } from './roles.ts'
import { migrateStorage } from './storage.ts'
import {
  board,
  dispatchAccept,
  dispatchHook,
  dispatchKey,
  dispatchPrefix,
  validSessionId,
  type RawRow,
} from './wasm.ts'

const crew = Rpc.define({
  id: 'crew',
  methods: {
    project: projectMethod,
    projects: projectsMethod,
    review: reviewMethod,
    board: {
      input: {
        type: 'object',
        properties: { sessionID: { type: 'string' }, includeOlder: { type: 'boolean' } },
        required: ['sessionID'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: {
          project: { type: ['object', 'null'] },
          handoffs: { type: 'object' },
          roots: { type: 'array' },
          olderCount: { type: 'integer', minimum: 0 },
        },
        required: ['project', 'handoffs', 'roots', 'olderCount'],
      },
    },
  },
  events: {
    project: { schema: { type: 'object', properties: {} } },
    models: { schema: { type: 'object', properties: {} } },
  },
})

const maxDepth = 16
const boardConcurrency = 8

type Info = Awaited<ReturnType<Plugin.Context['session']['get']>>

type PermissionCount = (sessionID: string) => Promise<number>
const key = Symbol.for('opencode-crew.permission-counts')
const registry = globalThis as typeof globalThis & { [key]?: Map<PermissionCount, string> }
const readers = registry[key] ??= new Map<PermissionCount, string>()

async function pendingPermissions(info: Info) {
  const counts = []
  for (const [read, directory] of readers) {
    if (directory === info.location.directory) counts.push(read(info.id))
  }
  if (!counts.length) return null
  return Math.max(...(await Promise.all(counts)))
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, index: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      out[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return out
}

function isActive(info: Info) {
  return info.time.busy !== undefined && (info.time.idle === undefined || info.time.busy > info.time.idle)
}

export default Plugin.define({
  id: 'crew',
  async setup(ctx) {
    await migrateStorage(ctx.storage)
    const projects = await registerProjects(ctx, () => registration.events.emit('project', {}))
    await ctx.tool.hook('execute.after', async (event) => {
      const output = 'result' in event ? event.result.output : undefined
      const outputSessionID =
        output &&
        typeof output === 'object' &&
        'sessionID' in output &&
        typeof output.sessionID === 'string'
          ? output.sessionID
          : null
      const hook = dispatchHook({
        agent: event.agent,
        tool: event.tool,
        status: event.status,
        codemode: event.codemode,
        output_session_id: outputSessionID,
      })
      if (!hook.accept || outputSessionID === null) return
      try {
        const data = await ctx.session.get({ sessionID: outputSessionID })
        if (
          !dispatchAccept({
            agent: event.agent,
            session_agent: data.agent ?? null,
            has_parent: Boolean(data.parentID),
            has_fork: Boolean(data.fork),
          })
        )
          return
        const lead = await ctx.session.get({ sessionID: event.sessionID })
        if (lead.agent !== event.agent || lead.parentID || lead.fork) return
        const key = dispatchKey(lead.id, data.id)
        if (!key) return
        await ctx.storage.set(key, data.id)
        await projects.dispatch(lead.id, data.id, event.messageID)
      } catch (error) {
        console.warn('Crew could not record dispatch', event.id, error)
      }
    })

    const hidden = new Map<string, { row: RawRow; members: Set<string> }>()
    const controller = new AbortController()
    const events = ctx.event.subscribe({
      types: [
        'session.created', 'session.deleted', 'session.moved', 'session.renamed',
        'session.archived', 'session.unarchived', 'session.execution.started',
        'permission.asked', 'permission.replied', 'form.created',
      ],
      signal: controller.signal,
    })
    const scanning = new Set<Set<string>>()
    void (async () => {
      for await (const event of events) {
        const id = event.type === 'form.created' ? event.data.form.sessionID
          : event.type === 'session.created' ? event.data.parentID : event.data.sessionID
        if (!id) continue
        for (const changed of scanning) changed.add(id)
        for (const [root, entry] of hidden) if (entry.members.has(id)) hidden.delete(root)
      }
    })().catch((error) => {
      hidden.clear()
      controller.abort()
      console.warn('Crew activity events unavailable', error)
    })

    async function listChildren(parentID: string, depth: number, visited: Set<string>) {
      const items: Info[] = []
      if (depth >= maxDepth) return { items, incomplete: true }
      const cursors = new Set<string>()
      let cursor: string | undefined
      let incomplete = false
      do {
        const page = await ctx.session.list({ parentID, cursor }).catch(() => null)
        if (!page) {
          incomplete = true
          break
        }
        for (const item of page.data) {
          if (visited.has(item.id)) {
            incomplete = true
            continue
          }
          visited.add(item.id)
          items.push(item)
        }
        cursor = page.cursor?.next ?? undefined
        if (cursor && cursors.has(cursor)) {
          incomplete = true
          break
        }
        if (cursor) cursors.add(cursor)
      } while (cursor)
      return { items, incomplete }
    }

    async function children(parentID: string, depth: number, visited: Set<string>) {
      const { items, incomplete } = await listChildren(parentID, depth, visited)
      if (incomplete && !items.length) return { children: null }
      return {
        children: await mapLimit(items, boardConcurrency, (item) => row(item, depth + 1, visited)),
        childrenIncomplete: incomplete || undefined,
      }
    }

    async function reviewReady(ownerID: string) {
      const visited = new Set([ownerID])
      const changed = new Set<string>()
      scanning.add(changed)
      async function idle(sessionID: string, depth: number, parentID?: string): Promise<boolean> {
        const info = await ctx.session.get({ sessionID }).catch(() => null)
        if (!info || info.id !== sessionID || info.parentID !== parentID || !info.location.directory || isActive(info)) return false
        const [forms, permissions, { items, incomplete }] = await Promise.all([
          ctx.session.form.list({ sessionID }).then((forms) => forms.length).catch(() => null),
          pendingPermissions(info).catch(() => null),
          listChildren(sessionID, depth, visited),
        ])
        if (forms !== 0 || permissions !== 0 || incomplete) return false
        const descendants = await mapLimit(items, boardConcurrency, ({ id }) => idle(id, depth + 1, sessionID))
        return descendants.every(Boolean)
      }
      try {
        return await idle(ownerID, 0) && !controller.signal.aborted && ![...changed].some((id) => visited.has(id))
      } finally {
        scanning.delete(changed)
      }
    }

    async function row(info: Info, depth: number, visited: Set<string>): Promise<RawRow> {
      const sessionID = info.id
      const [forms, permissions, descendants] = await Promise.all([
        ctx.session.form
          .list({ sessionID })
          .then((r) => r.length)
          .catch(() => null),
        pendingPermissions(info).catch(() => null),
        children(sessionID, depth, visited),
      ])
      return {
        id: sessionID,
        available: true,
        title: info.title ?? null,
        directory: info.location.directory,
        agent: info.agent ?? null,
        outcome: info.outcome ?? null,
        forms,
        permissions: permissions || null,
        active: isActive(info),
        updated: info.time.updated,
        ...descendants,
      }
    }

    const unavailable = (id: string): RawRow => ({
      id,
      available: false,
      title: null,
      directory: '',
      agent: null,
      outcome: null,
      forms: null,
      active: false,
      updated: 0,
      children: null,
    })

    async function assignments(sessionID: string, includeOlder: boolean) {
      const prefix = dispatchPrefix(sessionID)
      if (!prefix) return { roots: [], ids: [], olderCount: 0 }
      const ids: string[] = []
      let after: string | undefined
      do {
        const page = await ctx.storage.scan({ prefix, after })
        for (const { key, value } of page.entries) {
          if (typeof value === 'string' && key === dispatchKey(sessionID, value)) ids.push(value)
        }
        after = page.next
      } while (after)
      const visited = new Set<string>(ids)
      const changed = new Set<string>()
      scanning.add(changed)
      try {
        const load = async (id: string) => {
          const info = await ctx.session.get({ sessionID: id }).catch(() => null)
          return info ? row(info, 0, visited) : unavailable(id)
        }
        const reused = new Map<string, number>()
        const roots = await mapLimit(ids, boardConcurrency, async (id, index) => {
          const cached = !includeOlder && hidden.get(id)
          if (!cached) return load(id)
          reused.set(id, index)
          return cached.row
        })
        let result = board(roots, includeOlder)
        const visible = new Set(result.roots.map((node) => node.id))
        const reload = [...reused].filter(([id]) => visible.has(id) || !hidden.has(id))
        if (reload.length) {
          await mapLimit(reload, boardConcurrency, async ([id, index]) => {
            hidden.delete(id)
            roots[index] = await load(id)
          })
          result = board(roots)
        }
        if (result.olderCount && !controller.signal.aborted) {
          const visible = new Set(result.roots.map((node) => node.id))
          for (const root of roots) {
            if (!root.available || reused.has(root.id) || visible.has(root.id) || hidden.has(root.id)) continue
            const members = new Set<string>()
            function collect(node: RawRow): boolean {
              members.add(node.id)
              return !changed.has(node.id) && node.forms !== null && !node.childrenIncomplete && !!node.children?.every(collect)
            }
            if (collect(root)) hidden.set(root.id, { row: { ...root, children: [] }, members })
          }
        }
        return { ...result, ids }
      } finally {
        scanning.delete(changed)
      }
    }

    const registration = await ctx.rpc.register(crew, {
      project: projects.project,
      projects: projects.projects,
      review: (input) => projects.review(input, reviewReady),
      async board(input) {
        const { sessionID, includeOlder = false } = input as { sessionID: string; includeOlder?: boolean }
        if (!validSessionId(sessionID)) return { roots: [], olderCount: 0, project: null, handoffs: {} }
        const { ids, ...result } = await assignments(sessionID, includeOlder)
        const state = await projects.read(sessionID, ids)
        return { ...result, ...state }
      },
    })
    const close = await registerRoles(ctx, () => registration.events.emit('models', {}), async (sessionID) =>
      (await assignments(sessionID, true)).roots,
    )
    const count: PermissionCount = async (sessionID) => (await ctx.permission.list({ sessionID })).length
    readers.set(count, ctx.location.directory)
    return () => {
      readers.delete(count)
      controller.abort()
      close()
    }
  },
})
