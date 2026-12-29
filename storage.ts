import type { Plugin } from '@opencode/plugin'
import type { Handoff, Pin, Project } from './gui/project.ts'
import { dispatchKey, readChoices, validSessionId, validStoredDecision } from './wasm.ts'

type Storage = Plugin.Context['storage']
const marker = 'schemaVersion'
const upgrades = [adoptVersionOne, adoptVersionTwo]

export type ProjectRecord = Project & { directory: string }
const reviewStates = ['pending', 'working', 'review', 'verified', 'closed', 'cancelled'] satisfies Handoff['reviewState'][]

export type Steering = {
  sourceMessageID: string
  priorUpdate: number
  scope: string
  criteria: string[]
  pinSources: string[]
  delivery: 'delivered' | 'failed' | 'uncertain'
}

export type HandoffRecord = Handoff & { steering: Steering | null }

const writerKey = Symbol.for('opencode-crew.storage-writers')
const registry = globalThis as typeof globalThis & { [writerKey]?: Map<string, Promise<void>> }
const writers = (registry[writerKey] ??= new Map<string, Promise<void>>())

export async function serializeStorage<T>(key: string, run: () => Promise<T>): Promise<T> {
  const result = (writers.get(key) ?? Promise.resolve()).then(run)
  const completion = result.then(() => undefined, () => undefined)
  writers.set(key, completion)
  try {
    return await result
  } finally {
    if (writers.get(key) === completion) writers.delete(key)
  }
}

export const nonnegativeInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

export const nonblank = (value: unknown): value is string => typeof value === 'string' && !!value.trim()

const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export const validPin = (value: unknown): value is Pin =>
  object(value) && nonblank(value.label) && nonblank(value.source)

export const validEvidence = (value: unknown): value is Handoff['evidence'][number] =>
  object(value) && nonblank(value.criterion) && nonblank(value.source)

function validProject(value: unknown): value is ProjectRecord {
  return object(value) && typeof value.title === 'string' && typeof value.goal === 'string' &&
    typeof value.instructions === 'string' && Array.isArray(value.pins) && value.pins.every(validPin) &&
    nonnegativeInteger(value.revision) && typeof value.archived === 'boolean' &&
    nonnegativeInteger(value.updatedAt) && nonblank(value.directory)
}

function validSteering(value: unknown): value is Steering {
  return object(value) && nonblank(value.sourceMessageID) && nonnegativeInteger(value.priorUpdate) &&
    nonblank(value.scope) && Array.isArray(value.criteria) && value.criteria.length > 0 &&
    value.criteria.every(nonblank) && Array.isArray(value.pinSources) && value.pinSources.every(nonblank) &&
    (value.delivery === 'delivered' || value.delivery === 'failed' || value.delivery === 'uncertain')
}

function validHandoff(value: unknown): value is HandoffRecord {
  return object(value) && typeof value.summary === 'string' && Array.isArray(value.evidence) &&
    value.evidence.every(validEvidence) && Array.isArray(value.gaps) && value.gaps.every(nonblank) &&
    (value.blocker === null || value.blocker === 'human' || value.blocker === 'external') &&
    typeof value.nextAction === 'string' && nonnegativeInteger(value.briefRevision) &&
    nonblank(value.steeringID) && reviewStates.some((state) => state === value.reviewState) &&
    nonnegativeInteger(value.updatedAt) && (value.steering === null || validSteering(value.steering))
}

async function adoptVersionOne(storage: Storage) {
  let after: string | undefined
  do {
    const page = await storage.scan({ prefix: '', after })
    for (const { key, value } of page.entries) {
      if (key === 'models') {
        const choices = readChoices(value)
        if (
          !value ||
          typeof value !== 'object' ||
          !('lead' in value) ||
          !('coordinator' in value) ||
          choices.lead !== value.lead ||
          choices.coordinator !== value.coordinator
        )
          throw new Error('Invalid Crew models. Repair or restore the saved preferences before retrying.')
      } else if (key.startsWith('dispatch/')) {
        const [, lead, owner] = key.split('/')
        if (!lead || !owner || key !== dispatchKey(lead, owner) || value !== owner)
          throw new Error(`Invalid Crew dispatch. Repair or restore ${key} before retrying.`)
      } else if (key.startsWith('messages/')) {
        const [, lead, owner] = key.split('/')
        if (!validStoredDecision(key, value) || (await storage.get(dispatchKey(lead, owner))) !== owner)
          throw new Error(
            `Invalid Crew decision or missing dispatch. Repair or restore ${key} before retrying.`,
          )
      }
    }
    after = page.next
  } while (after)
}

async function adoptVersionTwo(storage: Storage) {
  for (const prefix of ['project/', 'handoff/']) {
    let after: string | undefined
    do {
      const page = await storage.scan({ prefix, after })
      for (const { key, value } of page.entries) {
        const [, lead, owner, extra] = key.split('/')
        const link = owner && dispatchKey(lead, owner)
        const valid = prefix === 'project/'
          ? key === `${prefix}${lead}` && validSessionId(lead) && validProject(value)
          : !!link && extra === undefined && validHandoff(value) && (await storage.get(link)) === owner
        if (!valid) throw new Error(`Invalid Crew ${prefix.slice(0, -1)}. Repair or restore ${key} before retrying.`)
      }
      after = page.next
    } while (after)
  }
}

async function version(storage: Storage) {
  const value = await storage.get(marker)
  if (value === undefined) return 0
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
    throw new Error('Invalid Crew schemaVersion. Restore the original storage marker before retrying.')
  if (value > upgrades.length)
    throw new Error(
      `Crew storage schema ${value} is newer than supported version ${upgrades.length}. Upgrade Crew.`,
    )
  return value
}

export async function migrateStorage(storage: Storage) {
  try {
    await serializeStorage(marker, async () => {
      let current = await version(storage)
      while (current < upgrades.length) {
        await upgrades[current](storage)
        if ((await version(storage)) === current) await storage.set(marker, current + 1)
        const committed = await version(storage)
        if (committed <= current) throw new Error('The Crew schema marker did not advance.')
        current = committed
      }
    })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Crew storage upgrade failed. Check storage before retrying. ${reason}`, { cause: error })
  }
}
