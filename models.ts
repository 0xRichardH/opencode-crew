import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin } from '@opencode/plugin'
import { catalog as catalogModels, config, readChoices as readWasmChoices, validateModels } from './wasm.ts'

const key = 'models'
const defaults = { lead: config.default_lead, coordinator: config.default_coordinator }
type Choices = { lead: string; coordinator: string }
type PstackStatus = { status: 'active' } | { status: 'missing' } | { status: 'failed'; error: string }
const promptPath = fileURLToPath(new URL('./prompts/setup-crew.md', import.meta.url))
const pstackSpec = 'github:0xRichardH/opencode-pstack'
const pstackAddTimeoutMs = 60_000
const pstackGitPattern = /^(?:(?:git\+)?(?:https:\/\/|ssh:\/\/git@)github\.com\/|github:)0xRichardH\/opencode-pstack(?:\.git)?(?:[#@].*)?$/i

export function isPstackPackage(target: string) {
  return target === 'opencode-pstack' || target.startsWith('opencode-pstack@') || pstackGitPattern.test(target)
}

async function isPstackLocal(path: string) {
  if (basename(path) === 'opencode-pstack') return true
  try {
    const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8')) as { name?: unknown }
    return pkg.name === 'opencode-pstack'
  } catch {
    return false
  }
}

async function pstackStatus(ctx: Plugin.Context): Promise<PstackStatus> {
  const { data } = await ctx.plugin.list()
  let failed: PstackStatus | undefined
  for (const plugin of data) {
    const matches =
      plugin.id === 'opencode-pstack' ||
      (plugin.source.type === 'package' && isPstackPackage(plugin.source.target)) ||
      (plugin.source.type === 'local' && (await isPstackLocal(plugin.source.path)))
    if (!matches) continue
    if (plugin.state.status === 'active') return { status: 'active' }
    failed = { status: 'failed', error: plugin.state.error }
  }
  return failed ?? { status: 'missing' }
}

function addPstack() {
  return new Promise<void>((resolve, reject) => {
    execFile(
      'opencode',
      ['plugin', 'add', pstackSpec],
      { encoding: 'utf8', timeout: pstackAddTimeoutMs },
      (error, stdout, stderr) => {
        if (!error) return resolve()
        const detail = [stderr.trim(), stdout.trim(), error.message].filter(Boolean).join('\n')
        reject(new Error(`Failed to add the pstack plugin: ${detail}`))
      },
    )
  })
}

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
        const pstack = await pstackStatus(ctx)
        if (pstack.status === 'failed') {
          throw new Error(`The pstack plugin failed to load: ${pstack.error}`)
        }
        let pstackNote = 'Already active'
        if (pstack.status === 'missing') {
          await addPstack()
          pstackNote = 'Added opencode-pstack just now (enable or reload if prompted; use /setup-pstack for worker models)'
        }
        const filter = prompt.text.trim()
        const text = setupPrompt
          .replace('{{filter}}', filter || '(none)')
          .replace('{{pstack}}', pstackNote)
        await ctx.session.prompt({ ...prompt, sessionID, delivery, text })
      },
    }),
  )
  const controller = new AbortController()
  const events = ctx.event.subscribe({
    types: ['rpc.crew.models', 'model.updated'],
    signal: controller.signal,
  })
  void (async () => {
    for await (const event of events) {
      try {
        if (event.type === 'rpc.crew.models' || event.type === 'model.updated') await reload()
      } catch (error) {
        console.warn('Crew model setup failed', error)
      }
    }
  })()
  return () => controller.abort()
}
