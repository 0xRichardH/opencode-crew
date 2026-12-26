import type { Plugin } from '@opencode/plugin'
import { dispatchKey, readChoices, validStoredDecision } from './wasm.ts'

type Storage = Plugin.Context['storage']
const marker = 'schemaVersion'
const upgrades = [adoptVersionOne]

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
    let current = await version(storage)
    while (current < upgrades.length) {
      await upgrades[current](storage)
      if ((await version(storage)) === current) await storage.set(marker, current + 1)
      const committed = await version(storage)
      if (committed <= current) throw new Error('The Crew schema marker did not advance.')
      current = committed
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`Crew storage upgrade failed. Check storage before retrying. ${reason}`, { cause: error })
  }
}
