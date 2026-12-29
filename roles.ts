import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Model, type Plugin } from '@opencode/plugin'
import type { Row } from './gui/row.ts'
import { readChoices, registerSetup } from './models.ts'
import { config, resolveRoles, type ResolveResult } from './wasm.ts'

const lead = config.lead
const coordinator = config.coordinator
const checkin = config.checkin
const coordinatorClause = /Resolve the `crew-coordinator` model [^\n;]+?(?= unless the user specifies another model)/
const promptPath = (id: string) => fileURLToPath(new URL(`./prompts/${id}.md`, import.meta.url))
const promptText = async (id: string) => (await readFile(promptPath(id), 'utf8')).trim()

function parseModelRef(ref: string | null) {
  if (!ref) return undefined
  try {
    return Model.Ref.parse(ref)
  } catch (error) {
    console.warn('Crew ignored invalid model reference', ref, error)
    return undefined
  }
}

function leadSystem(template: string, resolved: ResolveResult) {
  if (!resolved.coordinator) return template
  return template.replace(coordinatorClause, `Resolve the \`crew-coordinator\` model as ${resolved.coordinator}`)
}

async function loadState(ctx: Plugin.Context) {
  const [choices, models] = await Promise.all([readChoices(ctx), ctx.model.list()])
  const resolved = resolveRoles(choices, models.data)
  return { choices, resolved }
}

async function nativeRequests(sessionID: string, roots: (id: string) => Promise<Row[]>) {
  const requests: { ownerID: string; sessionID: string; forms: number | null; permissions: number | null }[] = []
  function visit(ownerID: string, row: Row) {
    if (row.forms || row.permissions) {
      requests.push({ ownerID, sessionID: row.id, forms: row.forms, permissions: row.permissions })
    }
    for (const child of row.children ?? []) visit(ownerID, child)
  }
  try {
    for (const root of await roots(sessionID)) visit(root.id, root)
  } catch {
    return '\n\nNative request snapshot unavailable. Recheck the complete board.'
  }
  return requests.length ? `\n\nRecheck these native requests in their owning sessions. ${JSON.stringify(requests)}` : ''
}

export async function registerRoles(
  ctx: Plugin.Context,
  notify: () => Promise<void>,
  roots: (sessionID: string) => Promise<Row[]>,
) {
  const [main, owner, report] = await Promise.all([lead, coordinator, checkin].map(promptText))
  const system = main.replace('{{checkin}}', promptPath(checkin))
  let state = await loadState(ctx)
  await ctx.agent.transform((editor) => {
    editor.update(lead, (agent) => {
      agent.mode = 'primary'
      agent.system = leadSystem(system, state.resolved)
      agent.description = 'Discuss decisions and route work to Crew coordinators'
      agent.model = parseModelRef(state.resolved.lead)
    })
    editor.update(coordinator, (agent) => {
      agent.mode = 'primary'
      agent.system = owner
      agent.model = parseModelRef(state.resolved.coordinator)
      agent.description = 'Deliver and verify one OpenCode task, coordinating workers as needed'
    })
  })
  await ctx.command.transform((editor) => {
    editor.add({
      name: checkin,
      description: 'Show decisions, work in progress and results in this Crew thread',
      async execute({ sessionID, prompt, delivery }) {
        const [session, live] = await Promise.all([ctx.session.get({ sessionID }), loadState(ctx)])
        if (session.agent !== lead) await ctx.session.switchAgent({ sessionID, agent: lead })
        const leadModel = parseModelRef(live.resolved.lead)
        if (leadModel) await ctx.session.switchModel({ sessionID, model: leadModel })
        const requests = await nativeRequests(sessionID, roots)
        await ctx.session.prompt({ ...prompt, sessionID, delivery, text: report + requests })
      },
    })
  })
  return registerSetup(ctx, notify, async () => {
    const next = await loadState(ctx)
    if (
      next.choices.lead === state.choices.lead &&
      next.choices.coordinator === state.choices.coordinator &&
      next.resolved.lead === state.resolved.lead &&
      next.resolved.coordinator === state.resolved.coordinator
    ) {
      return
    }
    state = next
    await ctx.agent.reload()
  })
}
