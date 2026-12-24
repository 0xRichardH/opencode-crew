import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Model, type Plugin } from '@opencode/plugin'

export const lead = 'crew-lead'
export const coordinator = 'crew-coordinator'
const checkin = 'crew-checkin'
const promptPath = (id: string) => fileURLToPath(new URL(`./prompts/${id}.md`, import.meta.url))
const promptText = async (id: string) => (await readFile(promptPath(id), 'utf8')).trim()

export async function registerRoles(ctx: Plugin.Context) {
  const [main, owner, report] = await Promise.all([lead, coordinator, checkin].map(promptText))
  const system = main.replace('{{checkin}}', promptPath(checkin))
  const model = Model.Ref.parse('magpie/agy-cli/gemini-4-neon')
  await ctx.agent.transform((editor) => {
    editor.update(lead, (agent) => {
      agent.mode = 'primary'
      agent.system = system
      agent.description = 'Discuss decisions and route work to Crew coordinators'
      agent.model = model
    })
    editor.update(coordinator, (agent) => {
      agent.mode = 'primary'
      agent.system = owner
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
        await ctx.session.switchModel({ sessionID, model })
        await ctx.session.prompt({ ...prompt, sessionID, delivery, text: report })
      },
    })
  })
}
