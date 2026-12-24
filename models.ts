import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { Plugin } from '@opencode/plugin'
import { catalog as catalogModels, config, readChoices as readWasmChoices, validateModels } from './wasm'

const key = 'models'
export const defaults = { lead: config.default_lead, coordinator: config.default_coordinator }
type Choices = { lead: string; coordinator: string }
const promptPath = fileURLToPath(new URL('./prompts/setup-crew.md', import.meta.url))

export async function readChoices(ctx: Plugin.Context): Promise<Choices> {
  return readWasmChoices(await ctx.storage.get(key))
}

async function catalog(ctx: Plugin.Context) {
  return catalogModels((await ctx.model.list()).data)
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
          return { content: JSON.stringify({ current, defaults, models }) }
        }
        if (typeof value.lead !== 'string' || typeof value.coordinator !== 'string') {
          const result = validateModels({
            lead: typeof value.lead === 'string' ? value.lead : null,
            coordinator: typeof value.coordinator === 'string' ? value.coordinator : null,
            expected: null,
            current: defaults,
            models: [],
          })
          return { content: JSON.stringify({ error: result.error }) }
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
        const [models, latest] = await Promise.all([ctx.model.list(), readChoices(ctx)])
        const result = validateModels({
          lead: value.lead,
          coordinator: value.coordinator,
          expected: expected ?? null,
          current: latest,
          models: models.data,
        })
        if (!result.ok)
          return {
            content: JSON.stringify({
              error: result.error,
            }),
          }
        if (result.lead === null || result.coordinator === null)
          return {
            content: JSON.stringify({
              error: 'Provide both lead and coordinator to save, or omit both to read.',
            }),
          }
        await ctx.storage.set(key, { lead: result.lead, coordinator: result.coordinator })
        await reload()
        await notify()
        return {
          content: JSON.stringify({
            saved: { lead: result.lead, coordinator: result.coordinator },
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
