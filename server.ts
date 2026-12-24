import { Plugin, Rpc } from '@opencode/plugin'
import { registerRoles, lead, coordinator } from './roles'
import type { Row } from './gui/row'

const pairs = new Map([
  [lead, coordinator],
  ['op-x', 'op-orchestrator'],
])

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
      if (
        !pairs.has(event.agent) ||
        event.tool !== 'opencode_session_create' ||
        event.status !== 'completed' ||
        !event.codemode
      )
        return
      const output = event.result.output
      if (
        !output ||
        typeof output !== 'object' ||
        !('sessionID' in output) ||
        typeof output.sessionID !== 'string'
      )
        return
      try {
        const data = await ctx.session.get({ sessionID: output.sessionID })
        if (data.agent !== pairs.get(event.agent) || data.parentID || data.fork) return
        await ctx.storage.set(`dispatch/${event.sessionID}/${data.id}`, data.id)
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

    async function row(info: Info): Promise<Row> {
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
        title: info.title ?? info.id,
        directory: info.location.directory,
        agent: info.agent ?? '',
        outcome: info.outcome ?? null,
        forms,
        permissions: null,
        children: descendants,
      }
    }

    const registration = await ctx.rpc.register(crew, {
      async board(input) {
        const { sessionID } = input as { sessionID: string }
        if (!/^ses_[a-zA-Z0-9]+$/.test(sessionID)) return { roots: [] }
        const ids: string[] = []
        let after: string | undefined
        do {
          const page = await ctx.storage.scan({ prefix: `dispatch/${sessionID}/`, after })
          for (const entry of page.entries) if (typeof entry.value === 'string') ids.push(entry.value)
          after = page.next
        } while (after)
        const roots = await Promise.all(
          ids.map(async (id) => {
            const info = await ctx.session.get({ sessionID: id }).catch(() => null)
            if (info) return row(info)
            return {
              id,
              title: 'Session unavailable',
              directory: '',
              agent: '',
              outcome: null,
              forms: null,
              permissions: null,
              children: null,
            }
          }),
        )
        return { roots }
      },
    })
    return registerRoles(ctx, () => registration.events.emit('models', {}))
  },
})
