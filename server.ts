import { Plugin, Rpc } from '@opencode/plugin'
import { registerRoles } from './roles'
import {
  board,
  dispatchAccept,
  dispatchHook,
  dispatchKey,
  dispatchPrefix,
  validSessionId,
  type RawRow,
} from './wasm'

const crew = Rpc.define({
  id: 'crew',
  methods: {
    board: {
      input: {
        type: 'object',
        properties: { sessionID: { type: 'string' } },
        required: ['sessionID'],
        additionalProperties: false,
      },
      output: { type: 'object', properties: { roots: { type: 'array' } }, required: ['roots'] },
    },
  },
  events: { models: { schema: { type: 'object', properties: {} } } },
})

type Info = Awaited<ReturnType<Plugin.Context['session']['get']>>

export default Plugin.define({
  id: 'crew',
  async setup(ctx) {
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
        await ctx.storage.set(dispatchKey(event.sessionID, data.id), data.id)
      } catch (error) {
        console.warn('Crew could not record dispatch', event.id, error)
      }
    })

    async function children(parentID: string) {
      const result: Info[] = []
      let cursor: string | undefined
      do {
        const page = await ctx.session.list({ parentID, cursor })
        result.push(...page.data)
        cursor = page.cursor?.next ?? undefined
      } while (cursor)
      return Promise.all(result.map(row))
    }

    async function row(info: Info): Promise<RawRow> {
      const sessionID = info.id
      const [forms, descendants] = await Promise.all([
        ctx.session.form
          .list({ sessionID })
          .then((r) => r.length)
          .catch(() => null),
        children(sessionID).catch(() => null),
      ])
      return {
        id: sessionID,
        available: true,
        title: info.title ?? null,
        directory: info.location.directory,
        agent: info.agent ?? null,
        outcome: info.outcome ?? null,
        forms,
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
      children: null,
    })

    const registration = await ctx.rpc.register(crew, {
      async board(input) {
        const { sessionID } = input as { sessionID: string }
        if (!validSessionId(sessionID)) return { roots: [] }
        const ids: string[] = []
        let after: string | undefined
        do {
          const page = await ctx.storage.scan({ prefix: dispatchPrefix(sessionID), after })
          for (const entry of page.entries) if (typeof entry.value === 'string') ids.push(entry.value)
          after = page.next
        } while (after)
        const roots = await Promise.all(
          ids.map(async (id) => {
            const info = await ctx.session.get({ sessionID: id }).catch(() => null)
            return info ? row(info) : unavailable(id)
          }),
        )
        return board(roots)
      },
    })
    return registerRoles(ctx, () => registration.events.emit('models', {}))
  },
})
