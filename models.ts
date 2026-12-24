import type { Plugin } from '@opencode/plugin'

const key = 'models'
export const defaults = { lead: 'magpie/agy-cli/gemini-4-neon', coordinator: 'Routing rule' }
type Choices = { lead: string; coordinator: string }
type Role = keyof Choices
type Fields = Parameters<Plugin.Context['session']['form']['create']>[0]['fields']
type Answer = Record<string, unknown>

export async function readChoices(ctx: Plugin.Context): Promise<Choices> {
  const value = await ctx.storage.get(key)
  if (
    value &&
    typeof value === 'object' &&
    'lead' in value &&
    'coordinator' in value &&
    typeof value.lead === 'string' &&
    typeof value.coordinator === 'string'
  )
    return { lead: value.lead, coordinator: value.coordinator }
  return { ...defaults }
}

async function catalog(ctx: Plugin.Context) {
  const models = new Map<string, string[]>()
  for (const model of (await ctx.model.list()).data) {
    if (!model.enabled || (model.type ?? 'chat') !== 'chat') continue
    const id = `${model.providerID}/${model.id}`
    models.set(id, [id, ...model.variants.map((v) => `${id}#${v.id}`)])
  }
  return models
}

function field(key: string, title: string, values: string[], description?: string) {
  return {
    key,
    title,
    description,
    type: 'string' as const,
    required: true,
    options: [...new Set(values)].map((value) => ({ value, label: value })),
  }
}

export async function registerSetup(
  ctx: Plugin.Context,
  notify: () => Promise<void>,
  reload: () => Promise<void>,
) {
  const waiting = new Map<string, (answer: Answer) => Promise<void>>()
  const controller = new AbortController()
  const events = ctx.event.subscribe({
    types: ['form.replied', 'form.cancelled', 'rpc.crew.models'],
    signal: controller.signal,
  })
  void (async () => {
    for await (const event of events) {
      try {
        if (event.type === 'rpc.crew.models') {
          await reload()
          continue
        }
        const resume = waiting.get(event.data.id)
        waiting.delete(event.data.id)
        if (resume && event.type === 'form.replied') await resume(event.data.answer)
      } catch (error) {
        console.warn('Crew model setup failed', error)
      }
    }
  })()

  await ctx.command.transform((editor) =>
    editor.add({
      name: 'setup-crew',
      description: 'Choose lead and coordinator models. Add a provider or model name to filter.',
      async execute({ sessionID, prompt }) {
        const filter = prompt.text.trim().toLowerCase()
        const current = await readChoices(ctx)
        const models = await catalog(ctx)
        const names = [...models.keys()].filter((id) => id.toLowerCase().includes(filter)).sort()
        async function notice(message: string) {
          await ctx.session.form.create({
            sessionID,
            title: 'Crew models',
            fields: [field('status', message, ['Close'])],
          })
        }
        if (!names.length)
          return notice('No matching chat models. Check your providers or run /setup-crew without a filter.')
        async function ask(title: string, fields: Fields, resume: (answer: Answer) => Promise<void>) {
          const form = await ctx.session.form.create({ sessionID, title, fields })
          waiting.set(form.id, resume)
        }
        function pick(role: Role) {
          const base = current[role].split('#')[0]
          const options = [base, defaults[role], ...names].filter(
            (id) => id === defaults.coordinator || models.has(id),
          )
          return field(
            role,
            role === 'lead' ? 'Crew lead' : 'Crew coordinator',
            options,
            `Current: ${current[role]}`,
          )
        }
        function variants(role: Role, id: string) {
          const options = models.get(id) ?? [defaults.coordinator]
          const selected = current[role]
          return field(
            role,
            role === 'lead' ? 'Lead variant' : 'Coordinator variant',
            options.includes(selected) ? [selected, ...options] : options,
          )
        }
        async function review(answer: Answer) {
          const lead = String(answer.lead)
          const coordinator = String(answer.coordinator)
          const summary = `Lead: ${lead}\nCoordinator: ${coordinator}\nApplies to new Crew sessions across projects.`
          const action = field('action', 'Save Crew defaults?', ['Cancel', 'Save'], summary)
          await ask('Review Crew models', [action], async (choice) => {
            if (choice.action !== 'Save') return
            const fresh = await catalog(ctx)
            const valid = (id: string) => fresh.get(id.split('#')[0])?.includes(id)
            const latest = await readChoices(ctx)
            if (
              !valid(lead) ||
              (coordinator !== defaults.coordinator && !valid(coordinator)) ||
              current.lead !== latest.lead ||
              current.coordinator !== latest.coordinator
            ) {
              return notice('Models or settings changed. Run /setup-crew again.')
            }
            await ctx.storage.set(key, { lead, coordinator })
            await reload()
            await notify()
          })
        }
        await ask('Crew models', [pick('lead'), pick('coordinator')], async (selected) => {
          await ask(
            'Crew variants',
            [variants('lead', String(selected.lead)), variants('coordinator', String(selected.coordinator))],
            review,
          )
        })
      },
    }),
  )
  return () => controller.abort()
}
