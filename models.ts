import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Plugin } from '@opencode/plugin'

const key = 'models'
export const defaults = { lead: 'magpie/agy-cli/gemini-4-neon', coordinator: 'Routing rule' }
type Choices = { lead: string; coordinator: string }
const promptPath = fileURLToPath(new URL('./prompts/setup-crew.md', import.meta.url))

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

function listCatalog(models: Map<string, string[]>) {
  return [...models].map(([model, refs]) => ({
    model,
    variants: refs.slice(1).map((ref) => ref.slice(model.length + 1)),
  }))
}

export async function registerSetup(
  ctx: Plugin.Context,
  notify: () => Promise<void>,
  reload: () => Promise<void>,
) {
  const setupPrompt = (await readFile(promptPath, 'utf8')).trim()
  await ctx.tool.transform((editor) => {
    editor.add({
      name: 'crew_models',
      description:
        'Read Crew lead and coordinator choices and enabled chat models with variants, or validate and save new choices.',
      options: { codemode: true },
      input: {
        type: 'object',
        properties: {
          lead: { type: 'string', description: 'Lead model reference to save.' },
          coordinator: {
            type: 'string',
            description: 'Coordinator model reference or Routing rule to save.',
          },
          expected: {
            type: 'object',
            properties: {
              lead: { type: 'string' },
              coordinator: { type: 'string' },
            },
            required: ['lead', 'coordinator'],
            additionalProperties: false,
            description: 'Current choices read before confirmation; rejects stale saves.',
          },
        },
        additionalProperties: false,
      },
      execute: async (input) => {
        const value = input as {
          lead?: unknown
          coordinator?: unknown
          expected?: unknown
        }
        if (value.lead === undefined && value.coordinator === undefined) {
          const [current, models] = await Promise.all([readChoices(ctx), catalog(ctx)])
          return { content: JSON.stringify({ current, defaults, models: listCatalog(models) }) }
        }
        if (typeof value.lead !== 'string' || typeof value.coordinator !== 'string')
          return {
            content: JSON.stringify({
              error: 'Provide both lead and coordinator to save, or omit both to read.',
            }),
          }
        let expected: Choices | undefined
        if (value.expected !== undefined) {
          const valueExpected = value.expected
          if (
            !valueExpected ||
            typeof valueExpected !== 'object' ||
            !('lead' in valueExpected) ||
            !('coordinator' in valueExpected) ||
            typeof valueExpected.lead !== 'string' ||
            typeof valueExpected.coordinator !== 'string'
          )
            return {
              content: JSON.stringify({
                error: 'expected must contain lead and coordinator strings.',
              }),
            }
          expected = {
            lead: valueExpected.lead,
            coordinator: valueExpected.coordinator,
          }
        }
        const [fresh, latest] = await Promise.all([catalog(ctx), readChoices(ctx)])
        const valid = (id: string) => Boolean(fresh.get(id.split('#')[0])?.includes(id))
        if (!valid(value.lead))
          return {
            content: JSON.stringify({
              error: `Invalid Crew lead model ${JSON.stringify(value.lead)}. Choose an enabled chat model or model#variant from crew_models.`,
            }),
          }
        if (value.coordinator !== defaults.coordinator && !valid(value.coordinator))
          return {
            content: JSON.stringify({
              error: `Invalid Crew coordinator ${JSON.stringify(value.coordinator)}. Choose ${JSON.stringify(defaults.coordinator)} or an enabled chat model or model#variant from crew_models.`,
            }),
          }
        if (expected && (expected.lead !== latest.lead || expected.coordinator !== latest.coordinator))
          return {
            content: JSON.stringify({
              error: 'Models or settings changed. Run /setup-crew again.',
            }),
          }
        await ctx.storage.set(key, { lead: value.lead, coordinator: value.coordinator })
        await reload()
        await notify()
        return {
          content: JSON.stringify({
            saved: { lead: value.lead, coordinator: value.coordinator },
          }),
        }
      },
    })
  })
  await ctx.command.transform((editor) =>
    editor.add({
      name: 'setup-crew',
      description:
        'Configure lead and coordinator models through the agent. Add a provider or model name to filter.',
      async execute({ sessionID, prompt, delivery }) {
        const filter = prompt.text.trim()
        const text = setupPrompt.replace('{{filter}}', filter || '(none)')
        await ctx.session.prompt({ ...prompt, sessionID, delivery, text })
      },
    }),
  )
  const controller = new AbortController()
  const events = ctx.event.subscribe({
    types: ['rpc.crew.models'],
    signal: controller.signal,
  })
  void (async () => {
    for await (const event of events) {
      try {
        if (event.type === 'rpc.crew.models') await reload()
      } catch (error) {
        console.warn('Crew model setup failed', error)
      }
    }
  })()
  return () => controller.abort()
}
