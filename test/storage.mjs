import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

export function storageFixture(root) {
  const plugin = join(root, 'crew-storage-fixture')
  const scenario = join(plugin, 'scenario.json')
  const snapshot = join(plugin, 'snapshot.json')
  mkdirSync(plugin)
  writeFileSync(scenario, '{}')
  writeFileSync(
    join(plugin, 'package.json'),
    JSON.stringify({ name: 'crew-storage-fixture', version: '1.0.0', type: 'module', exports: './index.ts' }),
  )
  writeFileSync(join(plugin, 'index.ts'), `
import { readFileSync, writeFileSync } from 'node:fs'
import crew from ${JSON.stringify(resolve(import.meta.dirname, '../server.ts'))}

export default {
  ...crew,
  async setup(ctx) {
    const { storage } = ctx
    const { set = {}, remove = [], failWrite = false, failKey } = JSON.parse(readFileSync(${JSON.stringify(scenario)}, 'utf8'))
    async function scan() {
      const entries = []
      let after
      do {
        const page = await storage.scan({ prefix: '', after })
        entries.push(...page.entries)
        after = page.next
      } while (after)
      return Object.fromEntries(entries.map(({ key, value }) => [key, value]))
    }
    const original = await scan()
    for (const [key, value] of Object.entries(set)) await storage.set(key, value)
    for (const key of remove) await storage.remove(key)
    const before = Object.keys(set).length || remove.length ? await scan() : original
    let writeFailed = false
    const failingStorage = {
      ...storage,
      async set(key, value) {
        if (!failWrite && (key !== failKey || writeFailed)) return storage.set(key, value)
        writeFailed = true
        throw new Error('Crew storage fixture write failed')
      },
    }
    try {
      return await crew.setup(failWrite || failKey ? { ...ctx, storage: failingStorage } : ctx)
    } finally {
      writeFileSync(${JSON.stringify(snapshot)}, JSON.stringify({ original, before, after: await scan(), writeFailed }))
    }
  },
}
`)
  return {
    plugin,
    read: () => JSON.parse(readFileSync(snapshot, 'utf8')),
    configure(input) {
      rmSync(snapshot, { force: true })
      writeFileSync(scenario, JSON.stringify(input))
    },
  }
}

export function checkFreshStorage({ read }) {
  const { before, after } = read()
  assert.deepEqual(before, {})
  assert.equal(after.schemaVersion, 1, 'Fresh Crew storage must write schemaVersion 1')
  assert.deepEqual(after, { schemaVersion: 1 })
}

export async function storageChecks({ storage, start, stop, api, call, sessionID, ownerID }) {
  const id = 'fixture-storage-upgrade'
  for (const [session, input] of [
    [ownerID, { action: 'ask', sessionID, id, question: 'Which format should we keep?', choices: ['CSV', 'JSON'] }],
    [sessionID, { action: 'escalate', ownerID, id, revision: 1, basis: 'The format needs a decision.' }],
  ]) {
    const result = await call(session, `storage-${input.action}`, 'execute', {
      code: `return await tools.crew_report(${JSON.stringify(input)})`,
    })
    assert.equal(JSON.parse(result).ok, true, result)
  }
  const inbox = async () => (await api('rpc/crew/board', { input: { sessionID } })).decisions
  const decisions = await inbox()
  assert.equal(decisions.find((item) => item.id === id)?.stage, 'inbox')

  const restart = async (name, scenario, status = 'active') => {
    await stop()
    storage.configure(scenario)
    const state = await start(status, storage.plugin)
    if (status === 'active') {
      assert.deepEqual(await inbox(), decisions, name)
    } else {
      assert.match(state.error, /Crew storage upgrade failed/, name)
      assert.ok(!(await api('agent')).some(({ id }) => id === 'crew-lead' || id === 'crew-coordinator'), name)
      assert.ok(!(await api('command')).some(({ name }) => name === 'crew-checkin' || name === 'setup-crew'), name)
      await assert.rejects(
        api('rpc/crew/board', { input: { sessionID: 'invalid' } }),
        { message: /^rpc[/]crew[/]board: [45][0-9]{2} / },
        name,
      )
    }
    return storage.read()
  }

  const unversioned = await restart('unversioned storage', { remove: ['schemaVersion'] })
  const { schemaVersion, ...records } = unversioned.original
  assert.equal(schemaVersion, 1)
  assert.ok(records.models)
  assert.equal(records[`dispatch/${sessionID}/${ownerID}`], ownerID)
  const decisionKey = `messages/${sessionID}/${ownerID}/${id}`
  assert.equal(records[decisionKey].decision.stage, 'inbox')
  const current = { ...records, schemaVersion: 1 }
  assert.deepEqual(unversioned.before, records)
  assert.deepEqual(unversioned.after, current)

  for (const { name, scenario, before, status, writeFailed = false } of [
    {
      name: 'explicit version zero',
      scenario: { set: { schemaVersion: 0 } },
      before: { ...records, schemaVersion: 0 },
    },
    { name: 'repeat startup', scenario: { failWrite: true }, before: current },
    {
      name: 'malformed version marker',
      scenario: { set: { schemaVersion: '1' } },
      before: { ...records, schemaVersion: '1' },
      status: 'failed',
    },
    {
      name: 'future version marker',
      scenario: { set: { schemaVersion: 2 } },
      before: { ...records, schemaVersion: 2 },
      status: 'failed',
    },
    {
      name: 'malformed legacy Inbox record',
      scenario: { set: { [decisionKey]: { decision: null } }, remove: ['schemaVersion'] },
      before: { ...records, [decisionKey]: { decision: null } },
      status: 'failed',
    },
    {
      name: 'migration write failure',
      scenario: { set: { [decisionKey]: records[decisionKey] }, failWrite: true },
      before: records,
      status: 'failed',
      writeFailed: true,
    },
    { name: 'recovery after failed write', scenario: { failKey: decisionKey }, before: records },
  ]) {
    const result = await restart(name, scenario, status)
    assert.deepEqual(result.before, before, name)
    assert.deepEqual(result.after, status === 'failed' ? before : current, name)
    assert.equal(result.writeFailed, writeFailed, name)
  }
  console.log('Verified Crew storage migration, blocked setup on invalid storage, and recovery')

  const mark = { sessionID, ownerID, id, revision: 2, action: 'mark' }
  const submit = () => api('rpc/crew/decision', { input: mark })
  assert.equal((await submit()).ok, false)
  assert.deepEqual(await inbox(), decisions)
  assert.equal((await submit()).ok, true)
  assert.equal((await inbox()).find((item) => item.id === id)?.stage, 'handled')
  console.log('Verified Mark reports save failure, keeps the decision in Inbox, and allows resubmission')
}
