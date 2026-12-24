import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Model, type Plugin } from '@opencode/plugin'
import { readChoices, registerSetup } from './models'
import { config, coordinatorChoice } from './wasm'

export const lead = config.lead
export const coordinator = config.coordinator
const checkin = config.checkin
const promptPath = (id: string) => fileURLToPath(new URL(`./prompts/${id}.md`, import.meta.url))
const promptText = async (id: string) => (await readFile(promptPath(id), 'utf8')).trim()

export async function registerRoles(ctx: Plugin.Context, notify: () => Promise<void>) {
  const [main, owner, report] = await Promise.all([lead, coordinator, checkin].map(promptText))
  const system = main.replace('{{checkin}}', promptPath(checkin))
  let choices = await readChoices(ctx)
  await ctx.agent.transform((editor) => {
    const choice = coordinatorChoice(choices.coordinator)
    editor.update(lead, (agent) => {
      agent.mode = 'primary'
      agent.system = system.replace('{{coordinator}}', choice.source)
      agent.description = 'Discuss decisions and route work to Crew coordinators'
      agent.model = Model.Ref.parse(choices.lead)
    })
    editor.update(coordinator, (agent) => {
      agent.mode = 'primary'
      agent.system = owner
      if (choice.explicit) agent.model = Model.Ref.parse(choices.coordinator)
      agent.description = 'Deliver and verify one OpenCode task, coordinating workers as needed'
    })
  })
  await ctx.command.transform((editor) => {
    editor.add({
      name: checkin,
      description: 'Show decisions, work in progress and results in this Crew thread',
      async execute({ sessionID, prompt, delivery }) {
        const session = await ctx.session.get({ sessionID })
        if (session.agent !== lead) await ctx.session.switchAgent({ sessionID, agent: lead })
        await ctx.session.switchModel({ sessionID, model: Model.Ref.parse(choices.lead) })
        await ctx.session.prompt({ ...prompt, sessionID, delivery, text: report })
      },
    })
  })
  return registerSetup(ctx, notify, async () => {
    const next = await readChoices(ctx)
    if (next.lead === choices.lead && next.coordinator === choices.coordinator) return
    choices = next
    await ctx.agent.reload()
  })
}
