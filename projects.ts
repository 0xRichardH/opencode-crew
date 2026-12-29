import type { Plugin } from '@opencode/plugin'
import { SessionMessage } from '@opencode/schema/session-message'
import { deliver } from './delivery.ts'
import type { Handoff, Pin, Project } from './gui/project.ts'
import {
  nonblank,
  nonnegativeInteger,
  serializeStorage,
  validEvidence,
  validPin,
  type HandoffRecord,
  type ProjectRecord,
  type Steering,
} from './storage.ts'
import { dispatchAccept, dispatchKey, dispatchPrefix, validSessionId } from './wasm.ts'

type Info = Awaited<ReturnType<Plugin.Context['session']['get']>>
type ProjectInput = Pick<Project, 'revision' | 'updatedAt'> &
  Partial<Pick<Project, 'goal' | 'instructions' | 'pins' | 'archived'>> & { sessionID: string }
type ProjectsInput = { directory: string; archived: boolean; after?: string }
type ProjectResult = { ok: boolean; project: Project | null; error?: string }
type ProjectsResult = { items: { sessionID: string; project: Project; available: boolean }[]; next?: string }
type Scope = Pick<Handoff, 'briefRevision' | 'steeringID'>
type ReviewInput = Scope & Pick<Handoff, 'updatedAt'> & {
  sessionID: string
  ownerID: string
  action: 'close' | 'reopen'
}
type Report = Scope & { updatedAt?: number } & Pick<Handoff, 'summary' | 'evidence' | 'gaps' | 'blocker' | 'nextAction'> & {
  sessionID: string
  reviewState: 'working' | 'review'
}
type Steer = {
  action: 'steer'
  ownerID: string
  briefRevision: number
  updatedAt: number
  scope: string
  criteria: string[]
  pinSources?: string[]
}
type LeadRequest = { action: 'read'; ownerID?: string } | Steer | (Scope & {
  action: 'verify' | 'close' | 'cancel'
  ownerID: string
  updatedAt: number
})

const text = { type: 'string' } as const
const moment = { type: 'integer', minimum: 0 } as const
const flag = { type: 'boolean' } as const
const texts = { type: 'array', items: text } as const
const expectedScope = { briefRevision: moment, steeringID: text }
const pins = {
  type: 'array',
  items: {
    type: 'object', properties: { label: text, source: text }, required: ['label', 'source'], additionalProperties: false,
  },
} as const
const briefFields = { goal: text, instructions: text, pins, archived: flag }
const projectSchema = {
  type: 'object',
  properties: { ...briefFields, title: text, revision: moment, updatedAt: moment },
  required: ['title', 'goal', 'instructions', 'pins', 'revision', 'archived', 'updatedAt'],
} as const

export const projectMethod = {
  input: {
    type: 'object',
    properties: { ...briefFields, sessionID: text, revision: moment, updatedAt: moment },
    required: ['sessionID', 'revision', 'updatedAt'],
    additionalProperties: false,
  },
  output: {
    type: 'object',
    properties: { ok: flag, project: { anyOf: [projectSchema, { type: 'null' }] }, error: text },
    required: ['ok', 'project'],
  },
}

export const projectsMethod = {
  input: {
    type: 'object', properties: { directory: text, archived: flag, after: text },
    required: ['directory', 'archived'], additionalProperties: false,
  },
  output: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object', properties: { sessionID: text, project: projectSchema, available: flag },
          required: ['sessionID', 'project', 'available'],
        },
      },
      next: text,
    },
    required: ['items'],
  },
}

export const reviewMethod = {
  input: {
    type: 'object',
    properties: {
      ...expectedScope, updatedAt: moment, sessionID: text, ownerID: text,
      action: { type: 'string', enum: ['close', 'reopen'] },
    },
    required: ['sessionID', 'ownerID', 'action', 'briefRevision', 'steeringID', 'updatedAt'],
    additionalProperties: false,
  },
  output: {
    type: 'object',
    properties: { ok: flag, error: text },
    required: ['ok'],
    additionalProperties: false,
  },
}

const dispositions = { verify: 'verified', close: 'closed', cancel: 'cancelled' } as const
const terminal = new Set<Handoff['reviewState']>(Object.values(dispositions))
const reject = (error: string) => ({ ok: false, error })
const nextUpdate = (previous: number) => Math.max(Date.now(), previous + 1)
const projectKey = (sessionID: string) => `project/${sessionID}`
const handoffKey = (sessionID: string, ownerID: string) => `handoff/${sessionID}/${ownerID}`
const sameStrings = (a: string[], b: string[]) => a.length === b.length && a.every((value, i) => value === b[i])
const samePins = (a: Pin[], b: Pin[]) =>
  a.length === b.length && a.every((pin, i) => pin.label === b[i].label && pin.source === b[i].source)

function showProject(record: ProjectRecord | null): Project | null {
  if (!record) return null
  const { directory, ...project } = record
  return project
}

function showHandoff(record: HandoffRecord | null): Handoff | null {
  if (!record) return null
  const { steering, ...handoff } = record
  return handoff
}

function freshProject(info: Info): ProjectRecord {
  return {
    title: info.title ?? 'Untitled project', directory: info.location.directory,
    goal: '', instructions: '', pins: [], archived: false, revision: 0, updatedAt: 0,
  }
}

function pendingHandoff(briefRevision: number, steeringID: string, updatedAt: number, steering: Steering | null): HandoffRecord {
  return {
    briefRevision, steeringID, updatedAt, steering,
    summary: '', evidence: [], gaps: [], blocker: null, nextAction: '', reviewState: 'pending',
  }
}

function leadRole(info: Info) {
  return !info.parentID && !info.fork && (info.agent === 'crew-lead' || info.agent === 'op-x')
}

function matchesScope(handoff: HandoffRecord | null, { briefRevision, steeringID }: Scope): handoff is HandoffRecord {
  return handoff !== null && handoff.briefRevision === briefRevision && handoff.steeringID === steeringID
}

function sameReport(previous: Handoff, input: Report) {
  return previous.reviewState === input.reviewState && previous.summary === input.summary &&
    previous.blocker === input.blocker && previous.nextAction === input.nextAction &&
    sameStrings(previous.gaps, input.gaps) && previous.evidence.length === input.evidence.length &&
    previous.evidence.every(({ criterion, source }, i) =>
      criterion === input.evidence[i].criterion && source === input.evidence[i].source,
    )
}

export async function registerProjects(ctx: Plugin.Context, notify: () => Promise<void>) {
  const { storage } = ctx
  const announce = () => notify().catch((error) => console.warn('Crew project refresh failed', error))
  const info = (sessionID: string) => validSessionId(sessionID)
    ? ctx.session.get({ sessionID }).then((value) => value.id === sessionID ? value : null).catch(() => null)
    : Promise.resolve(null)
  const storedProject = async (sessionID: string) =>
    (await storage.get(projectKey(sessionID))) as ProjectRecord | undefined ?? null
  const storedHandoff = async (sessionID: string, ownerID: string) =>
    (await storage.get(handoffKey(sessionID, ownerID))) as HandoffRecord | undefined ?? null

  async function* entries(prefix: string) {
    let after: string | undefined
    do {
      const page = await storage.scan({ prefix, after })
      yield* page.entries
      after = page.next
    } while (after)
  }

  async function linkedOwner(lead: Info, ownerID: string) {
    const key = dispatchKey(lead.id, ownerID)
    if (!key || lead.id === ownerID || (await storage.get(key)) !== ownerID) return null
    const owner = await info(ownerID)
    if (!owner || !dispatchAccept({
      agent: lead.agent!, session_agent: owner.agent ?? null,
      has_parent: Boolean(owner.parentID), has_fork: Boolean(owner.fork),
    })) return null
    return owner
  }

  async function saveReviewState(leadID: string, ownerID: string, previous: HandoffRecord, reviewState: Handoff['reviewState']) {
    const handoff = { ...previous, reviewState, updatedAt: nextUpdate(previous.updatedAt) }
    await storage.set(handoffKey(leadID, ownerID), handoff)
    await announce()
    return handoff
  }

  async function recoverProject(lead: Info, trustedDispatch = false) {
    const key = projectKey(lead.id)
    const previous = await storedProject(lead.id)
    if (previous) {
      const { title = 'Untitled project', location: { directory } } = lead
      if (previous.title === title && previous.directory === directory) return previous
      const current = { ...previous, title, directory }
      await storage.set(key, current)
      return current
    }
    if (!trustedDispatch) {
      for await (const { key, value } of entries(dispatchPrefix(lead.id))) {
        if (typeof value === 'string' && key === dispatchKey(lead.id, value) && await linkedOwner(lead, value)) {
          trustedDispatch = true
          break
        }
      }
    }
    if (!trustedDispatch) return null
    const project = freshProject(lead)
    await storage.set(key, project)
    return project
  }

  async function steer(lead: Info, current: ProjectRecord, previous: HandoffRecord | null, input: Steer, messageID: string) {
    const { ownerID, scope, criteria, updatedAt, pinSources = [] } = input
    if (!nonblank(scope) || !Array.isArray(criteria) || !criteria.length || !criteria.every(nonblank) ||
        !Array.isArray(pinSources) || !pinSources.every(nonblank) || !nonnegativeInteger(updatedAt))
      return reject('Provide the current handoff token, scope, and acceptance criteria')
    const selected = current.pins.filter(({ source }) => pinSources.includes(source))
    if (pinSources.some((source) => !selected.some((pin) => pin.source === source)))
      return reject('Select pins from the current brief')
    const key = handoffKey(lead.id, ownerID)
    const earlier = previous?.steering
    const retry = earlier && previous && previous.briefRevision === current.revision && earlier.priorUpdate === updatedAt &&
      earlier.scope === scope && sameStrings(earlier.criteria, criteria) && sameStrings(earlier.pinSources, pinSources)
    if (!retry && updatedAt !== (previous?.updatedAt ?? 0)) return reject('Stale handoff. Read Crew again.')
    if (retry && earlier.delivery === 'delivered')
      return { ok: true, handoff: showHandoff(previous), delivery: 'delivered' }
    if (retry && terminal.has(previous.reviewState)) return reject('This handoff is closed. Read Crew again.')

    const steering: Steering = retry ? earlier : {
      sourceMessageID: messageID, priorUpdate: updatedAt, scope, criteria, pinSources, delivery: 'uncertain',
    }
    const handoff = retry ? previous : pendingHandoff(
      current.revision, SessionMessage.ID.create(), nextUpdate(updatedAt), steering,
    )
    const { steeringID, briefRevision } = handoff
    const payload = {
      sessionID: lead.id, ownerID, steeringID, briefRevision, sourceMessageID: steering.sourceMessageID,
      goal: current.goal, instructions: current.instructions, pins: selected, scope, criteria,
    }
    const prompt = {
      id: steeringID,
      text: `Crew steering ${JSON.stringify(payload)}. Act within this assignment, keep native approvals in force, and report the current scope with crew_handoff.`,
    }
    if (retry && earlier.delivery === 'uncertain') {
      const history = await ctx.session.context({ sessionID: ownerID }).catch(() => [])
      if (!history.some((message) => message.id === steeringID && message.type === 'user' && message.text === prompt.text))
        return { ...reject('Steering delivery is uncertain'), handoff: showHandoff(handoff), delivery: 'uncertain' }
      steering.delivery = 'delivered'
    } else {
      steering.delivery = 'uncertain'
      await storage.set(key, handoff)
      steering.delivery = await deliver(ctx, ownerID, lead.id, prompt)
    }
    await storage.set(key, handoff)
    await announce()
    const result = { handoff: showHandoff(handoff), delivery: steering.delivery }
    return steering.delivery === 'delivered' ? { ok: true, ...result } : { ...reject('Steering delivery is pending'), ...result }
  }

  async function leadTool(leadID: string, agent: string, messageID: string, input: LeadRequest) {
    if (!validSessionId(leadID)) return reject('Invalid lead')
    return serializeStorage(leadID, async () => {
      const lead = await info(leadID)
      if (!lead || !leadRole(lead) || lead.agent !== agent) return reject('Invalid lead')
      const ownerID = input.ownerID
      if (ownerID !== undefined && !(await linkedOwner(lead, ownerID))) return reject('No matching Crew assignment')
      const current = await recoverProject(lead, ownerID !== undefined)
      const previous = ownerID === undefined ? null : await storedHandoff(leadID, ownerID)
      if (input.action === 'read') return {
        ok: true, project: showProject(current), steeringID: messageID,
        ...(ownerID === undefined ? {} : { handoff: showHandoff(previous) }),
      }
      if (!ownerID || !current || input.briefRevision !== current.revision) return reject('Missing assignment or stale brief')
      if (input.action === 'steer') return steer(lead, current, previous, input, messageID)
      const state = dispositions[input.action]
      if (!state || !matchesScope(previous, input))
        return reject('Stale steering. Read Crew again.')
      if (previous.reviewState === state) return { ok: true, handoff: showHandoff(previous) }
      if (terminal.has(previous.reviewState) || previous.updatedAt !== input.updatedAt)
        return reject('Stale or completed handoff. Read Crew again.')
      if (state === 'verified' && (previous.reviewState !== 'review' || previous.blocker || previous.gaps.length ||
          !previous.evidence.length || previous.steering?.criteria.some((criterion) =>
            !previous.evidence.some((evidence) => evidence.criterion === criterion),
          ))) return reject('Verification requires a current review with evidence for each criterion and no gaps or blockers')
      const handoff = await saveReviewState(leadID, ownerID, previous, state)
      return { ok: true, handoff: showHandoff(handoff) }
    })
  }

  async function report(ownerID: string, agent: string, input: Report) {
    const { sessionID, briefRevision, steeringID, reviewState, blocker, summary, nextAction, evidence, gaps } = input
    if (!dispatchKey(sessionID, ownerID) || !nonblank(steeringID) || !nonblank(summary) ||
        typeof nextAction !== 'string' || !Array.isArray(evidence) || !evidence.every(validEvidence) ||
        !Array.isArray(gaps) || !gaps.every(nonblank) ||
        (blocker !== 'human' && blocker !== 'external' && blocker !== null) ||
        (reviewState === 'working' ? !nonblank(nextAction) : reviewState !== 'review' || blocker !== null))
      return reject('Invalid handoff report')
    return serializeStorage(sessionID, async () => {
      const lead = await info(sessionID)
      if (!lead || !leadRole(lead) || (await linkedOwner(lead, ownerID))?.agent !== agent)
        return reject('No matching Crew assignment')
      const current = await storedProject(sessionID)
      const previous = await storedHandoff(sessionID, ownerID)
      if (!current || briefRevision !== current.revision || !matchesScope(previous, input) || terminal.has(previous.reviewState))
        return reject('Stale handoff. Use the current brief and steering.')
      if (sameReport(previous, input)) return { ok: true, handoff: showHandoff(previous) }
      if (previous.reviewState !== 'pending' || input.updatedAt !== undefined) {
        if (previous.updatedAt !== input.updatedAt) return reject('Stale report. Use the latest handoff update token.')
      }
      const handoff: HandoffRecord = {
        ...previous, summary, evidence: evidence.map(({ criterion, source }) => ({ criterion, source })),
        gaps, blocker, nextAction, reviewState, updatedAt: nextUpdate(previous.updatedAt),
        steering: previous.steering && { ...previous.steering, delivery: 'delivered' },
      }
      await storage.set(handoffKey(sessionID, ownerID), handoff)
      await announce()
      return { ok: true, handoff: showHandoff(handoff) }
    })
  }

  await ctx.tool.transform((editor) => {
    editor.add({
      name: 'crew_project',
      description: 'Lead reads the brief, steers a linked owner, or verifies its current review. Close or cancel only at the user’s direction.',
      options: { codemode: true },
      input: {
        type: 'object',
        properties: {
          ...expectedScope, updatedAt: moment, ownerID: text,
          action: { type: 'string', enum: ['read', 'steer', 'verify', 'close', 'cancel'] },
          scope: text, criteria: texts, pinSources: texts,
        },
        required: ['action'], additionalProperties: false,
      },
      async execute(input, caller) {
        return { content: JSON.stringify(await leadTool(caller.sessionID, caller.agent, caller.messageID, input as LeadRequest)) }
      },
    })
    editor.add({
      name: 'crew_handoff',
      description: 'Linked owner reports progress, blockers, or evidence for review under the current Crew steering.',
      options: { codemode: true },
      input: {
        type: 'object',
        properties: {
          ...expectedScope, updatedAt: moment, sessionID: text, summary: text, nextAction: text, gaps: texts,
          evidence: {
            type: 'array', items: {
              type: 'object', properties: { criterion: text, source: text },
              required: ['criterion', 'source'], additionalProperties: false,
            },
          },
          blocker: { anyOf: [{ type: 'string', enum: ['human', 'external'] }, { type: 'null' }] },
          reviewState: { type: 'string', enum: ['working', 'review'] },
        },
        required: ['sessionID', 'briefRevision', 'steeringID', 'summary', 'evidence', 'gaps', 'blocker', 'nextAction', 'reviewState'],
        additionalProperties: false,
      },
      async execute(input, caller) {
        return { content: JSON.stringify(await report(caller.sessionID, caller.agent, input as Report)) }
      },
    })
  })

  return {
    async dispatch(leadID: string, ownerID: string, steeringID: string) {
      if (!dispatchKey(leadID, ownerID) || !nonblank(steeringID)) return
      await serializeStorage(leadID, async () => {
        const lead = await info(leadID)
        if (!lead || !leadRole(lead) || !(await linkedOwner(lead, ownerID))) return
        const current = await recoverProject(lead, true)
        if (!current || await storedHandoff(leadID, ownerID)) return
        await storage.set(handoffKey(leadID, ownerID), pendingHandoff(current.revision, steeringID, nextUpdate(0), null))
        await announce()
      })
    },
    async read(sessionID: string, ids: string[]): Promise<{ project: Project | null; handoffs: Record<string, Handoff> }> {
      if (!validSessionId(sessionID)) return { project: null, handoffs: {} }
      return serializeStorage(sessionID, async () => {
        const lead = await info(sessionID)
        const handoffs: Record<string, Handoff> = {}
        if (!lead || !leadRole(lead)) return { project: null, handoffs }
        const project = showProject(await recoverProject(lead))
        await Promise.all(ids.map(async (ownerID) => {
          const key = dispatchKey(sessionID, ownerID)
          if (!key || (await storage.get(key)) !== ownerID) return
          const handoff = showHandoff(await storedHandoff(sessionID, ownerID))
          if (handoff) handoffs[ownerID] = handoff
        }))
        return { project, handoffs }
      })
    },
    async project(value: unknown): Promise<ProjectResult> {
      const input = value as ProjectInput
      const { sessionID, revision, updatedAt } = input
      const error = (message: string, record: ProjectRecord | null = null): ProjectResult =>
        ({ ...reject(message), project: showProject(record) })
      if (typeof sessionID !== 'string' || !validSessionId(sessionID) ||
          !nonnegativeInteger(revision) || !nonnegativeInteger(updatedAt) ||
          (input.goal !== undefined && typeof input.goal !== 'string') ||
          (input.instructions !== undefined && typeof input.instructions !== 'string') ||
          (input.pins !== undefined && (!Array.isArray(input.pins) || !input.pins.every(validPin))) ||
          (input.archived !== undefined && typeof input.archived !== 'boolean')) return error('Invalid project edit')
      return serializeStorage(sessionID, async () => {
        const lead = await info(sessionID)
        if (!lead || !leadRole(lead) || lead.location.directory !== ctx.location.directory) return error('Invalid lead or directory')
        const previous = await recoverProject(lead)
        const base = previous ?? freshProject(lead)
        const { goal = base.goal, instructions = base.instructions, pins = base.pins, archived = base.archived } = input
        const revised = goal !== base.goal || instructions !== base.instructions || !samePins(pins, base.pins)
        if (!revised && archived === base.archived) return { ok: true, project: showProject(previous) }
        if (revision !== base.revision || updatedAt !== base.updatedAt) return error('Stale project. Refresh Crew.', previous)
        if (!previous && !revised) return error('Save the brief before archiving a project')
        const current: ProjectRecord = {
          ...base, goal, instructions, pins: pins.map(({ label, source }) => ({ label, source })), archived,
          revision: base.revision + Number(revised), updatedAt: nextUpdate(base.updatedAt),
        }
        await storage.set(projectKey(sessionID), current)
        await announce()
        return { ok: true, project: showProject(current) }
      })
    },
    async review(value: unknown, ready: (ownerID: string) => Promise<boolean>) {
      const input = value as ReviewInput
      const { sessionID, ownerID, action, briefRevision, steeringID, updatedAt } = input
      if (!validSessionId(sessionID) || !validSessionId(ownerID) || !nonblank(steeringID) ||
          !nonnegativeInteger(briefRevision) || !nonnegativeInteger(updatedAt) || (action !== 'close' && action !== 'reopen'))
        return reject('Invalid review action')
      return serializeStorage(sessionID, async () => {
        const lead = await info(sessionID)
        if (!lead || !leadRole(lead) || lead.location.directory !== ctx.location.directory) return reject('Invalid lead or directory')
        if (!(await linkedOwner(lead, ownerID))) return reject('No matching Crew assignment')
        const current = await storedProject(sessionID)
        const previous = await storedHandoff(sessionID, ownerID)
        if (!current || briefRevision !== current.revision || !matchesScope(previous, input) || updatedAt !== previous.updatedAt)
          return reject('Stale review. Refresh Crew.')
        const { reviewState, summary, blocker } = previous
        const canTransition = action === 'close'
          ? reviewState === 'review'
          : reviewState === 'closed' || reviewState === 'verified'
        if (!canTransition || !nonblank(summary) || blocker !== null) return reject('Assignment has no eligible review')
        if (!(await ready(ownerID))) return reject('Cannot confirm the assignment is idle with no pending native requests. Refresh Crew.')
        await saveReviewState(sessionID, ownerID, previous, action === 'close' ? 'closed' : 'review')
        return { ok: true }
      })
    },
    async projects(value: unknown): Promise<ProjectsResult> {
      const { directory, archived, after } = value as ProjectsInput
      const items: ProjectsResult['items'] = []
      if (directory !== ctx.location.directory || !nonblank(directory) || typeof archived !== 'boolean' || (after !== undefined && !validSessionId(after)))
        return { items }
      const ids = new Set<string>()
      for (const prefix of ['project/', 'dispatch/']) {
        for await (const { key } of entries(prefix)) {
          const sessionID = key.split('/')[1]
          if ((!after || sessionID > after) && validSessionId(sessionID)) ids.add(sessionID)
        }
      }
      const candidates = [...ids].sort()
      for (const sessionID of candidates) {
        const item = await serializeStorage(sessionID, async () => {
          const lead = await info(sessionID)
          if (lead && !leadRole(lead)) return null
          const previous = await storedProject(sessionID)
          const current = lead && (previous || lead.location.directory === directory)
            ? await recoverProject(lead)
            : previous
          if (!current || current.directory !== directory || current.archived !== archived) return null
          return { sessionID, project: showProject(current)!, available: lead !== null }
        })
        if (!item) continue
        if (items.length === 4) return { items, next: items[items.length - 1].sessionID }
        items.push(item)
      }
      return { items }
    },
  }
}
