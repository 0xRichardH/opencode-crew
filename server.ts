import { Plugin, Rpc } from '@opencode/plugin'
import { decisionMethod, registerDecisions } from './decisions.ts'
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
    decision: decisionMethod,
    board: {
      input: {
        type: 'object',
        properties: { sessionID: { type: 'string' } },
        required: ['sessionID'],
        additionalProperties: false,
      },
      output: {
        type: 'object',
        properties: { roots: { type: 'array' }, decisions: { type: 'array' } },
        required: ['roots', 'decisions'],
      },
    },
  },
  events: {
    models: { schema: { type: 'object', properties: {} } },
    decision: { schema: { type: 'object', properties: {} } },
  },
})

const maxDepth = 16
const boardConcurrency = 8

type Info = Awaited<ReturnType<Plugin.Context['session']['get']>>

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next++
      if (index >= items.length) return
      out[index] = await fn(items[index])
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
        const key = dispatchKey(event.sessionID, data.id)
        if (!key) return
        await ctx.storage.set(key, data.id)
      } catch (error) {
        console.warn('Crew could not record dispatch', event.id, error)
      }
    })

    async function children(parentID: string, depth: number, visited: Set<string>): Promise<RawRow[]> {
      if (depth >= maxDepth) return []
      const result: Info[] = []
      let cursor: string | undefined
      do {
        const page = await ctx.session.list({ parentID, cursor })
        for (const item of page.data) {
          if (!visited.has(item.id)) {
            visited.add(item.id)
            result.push(item)
          }
        }
        cursor = page.cursor?.next ?? undefined
      } while (cursor)
      return mapLimit(result, boardConcurrency, (item) => row(item, depth + 1, visited))
    }

    async function row(info: Info, depth: number, visited: Set<string>): Promise<RawRow> {
      const sessionID = info.id
      const [forms, descendants] = await Promise.all([
        ctx.session.form
          .list({ sessionID })
          .then((r) => r.length)
          .catch(() => null),
        children(sessionID, depth, visited).catch(() => null),
      ])
      return {
        id: sessionID,
        available: true,
        title: info.title ?? null,
        directory: info.location.directory,
        agent: info.agent ?? null,
        outcome: info.outcome ?? null,
        forms,
        active: isActive(info),
        updated: info.time.updated,
        children: descendants,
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

    const decisions = await registerDecisions(ctx, () => registration.events.emit('decision', {}))
    const registration = await ctx.rpc.register(crew, {
      decision: decisions.decision,
      async board(input) {
        const { sessionID } = input as { sessionID: string }
        if (!validSessionId(sessionID)) return { roots: [], decisions: [] }
        const prefix = dispatchPrefix(sessionID)
        if (!prefix) return { roots: [], decisions: [] }
        const ids: string[] = []
        let after: string | undefined
        do {
          const page = await ctx.storage.scan({ prefix, after })
          for (const entry of page.entries) if (typeof entry.value === 'string') ids.push(entry.value)
          after = page.next
        } while (after)
        const visited = new Set<string>(ids)
        const roots = await mapLimit(ids, boardConcurrency, async (id) => {
          const info = await ctx.session.get({ sessionID: id }).catch(() => null)
          return info ? row(info, 0, visited) : unavailable(id)
        })
        return { ...board(roots), decisions: await decisions.list(sessionID, new Set(ids)) }
      },
    })
    return registerRoles(ctx, () => registration.events.emit('models', {}))
  },
})
