import { loadPermissions } from '../gui/row.ts'
import { olderChecks } from './older.mjs'
import { nestedPendingChecks, pendingChecks, pendingReadFixture } from './pending.mjs'
import { fetchChecks } from './fetch.mjs'
import { panelChecks } from './panel.mjs'
import { sidebarChecks } from './sidebar.mjs'
import { emptyProjectChecks, projectChecks, projectLifecycleChecks, projectReviewNativeChecks } from './projects.mjs'
import { checkFreshStorage, storageChecks, storageFixture } from './storage.mjs'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, readFileSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const root = mkdtempSync(join(tmpdir(), 'crew-'))
const config = join(root, 'config/opencode')
const home = join(root, 'studio')
const other = join(root, 'library')
const bin = join(root, 'bin')
const stubLog = join(root, 'opencode-stub.log')
const stubFail = join(root, 'opencode-stub-fail')
const opencode = execFileSync('which', ['opencode'], { encoding: 'utf8' }).trim()
const pending = new Map()
let modelRequestCount = 0
const model = createServer(async (req, res) => {
  modelRequestCount++
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  const marker = [...pending.keys()].find((key) => JSON.stringify(input.messages).includes(key))
  let queued = pending.get(marker)
  if (typeof queued === 'function') {
    pending.delete(marker)
    await queued()
    queued = undefined
  }
  const tool = Array.isArray(queued) ? queued[0] : queued
  let delta = { role: 'assistant', content: 'Local test response.' }
  if (JSON.stringify(input.messages).includes('## Objective'))
    delta.content =
      '## Objective\n- Check the fixture.\n\n## Work State\n### Completed\n- Created an assignment.\n\n## Next Move\n- Inspect the board.'
  let finish = 'stop'
  if (tool && input.tools?.some((t) => t.function.name === tool.name)) {
    if (Array.isArray(queued)) {
      queued.shift()
      if (!queued.length) pending.delete(marker)
    } else pending.delete(marker)
    delta = {
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: tool.id ?? `call_${marker}`,
          type: 'function',
          function: { name: tool.name, arguments: JSON.stringify(tool.args) },
        },
      ],
    }
    finish = 'tool_calls'
  }
  const common = { id: 'local', model: input.model, created: 1 }
  if (!input.stream) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(
      JSON.stringify({
        ...common,
        object: 'chat.completion',
        choices: [{ index: 0, message: delta, finish_reason: finish }],
      }),
    )
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const choice of [
    { delta, finish_reason: null },
    { delta: {}, finish_reason: finish },
  ]) {
    res.write(
      `data: ${JSON.stringify({ ...common, object: 'chat.completion.chunk', choices: [{ index: 0, ...choice }] })}\n\n`,
    )
  }
  res.end('data: [DONE]\n\n')
})
model.listen(0, '127.0.0.1')
await once(model, 'listening')
const password = crypto.randomUUID()
const env = {
  PATH: `${bin}:${process.env.PATH}`,
  OPENCODE_STUB_LOG: stubLog,
  OPENCODE_STUB_FAIL: stubFail,
  HOME: root,
  OPENCODE_TEST_HOME: root,
  OPENCODE_DISABLE_MODELS_FETCH: '1',
  OPENCODE_PASSWORD: password,
  CREW_TEST: 'local',
  XDG_CONFIG_HOME: join(root, 'config'),
  XDG_CACHE_HOME: join(root, 'cache'),
  XDG_DATA_HOME: join(root, 'data'),
  XDG_STATE_HOME: join(root, 'state'),
}
let server, address
async function stop() {
  if (server && server.exitCode === null && !server.signalCode) {
    const closed = once(server, 'close')
    server.kill('SIGKILL')
    await closed
  }
}
async function api(path, body, directory = home, method = body ? 'POST' : 'GET') {
  const response = await fetch(address + '/api/' + path, {
    method,
    headers: {
      authorization: `Basic ${Buffer.from('opencode:' + password).toString('base64')}`,
      'content-type': 'application/json',
      'x-opencode-directory': directory,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await response.text()
  assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 500)}`)
  if (path.startsWith('rpc/')) return JSON.parse(text).output
  if (text) return JSON.parse(text).data
}
async function start(expected = 'active', fixture) {
  server = spawn(opencode, ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
    cwd: home,
    env,
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  for await (const line of createInterface({ input: server.stdout })) {
    address = line.match(/server listening on (http:\/\/\S+)/)?.[1]
    if (address) break
  }
  assert.ok(address)
  for (let i = 0; i < 100; i++) {
    const plugin = (await api('plugin')).find((x) => x.id === 'crew' || (fixture && x.source?.path === fixture))
    const status = plugin?.state.status
    if (status === expected) return plugin.state
    if (status === 'active' || status === 'failed') assert.equal(status, expected, JSON.stringify(plugin))
    await delay(100)
  }
  assert.fail(`Crew did not reach plugin state ${expected}`)
}
const create = async (title, agent = 'crew-lead') =>
  (
    await api('session', {
      title,
      agent,
      location: { directory: home },
      model: { providerID: 'fixture', id: 'local' },
    })
  ).id
const wait = (id) => api(`experimental/session/${id}/wait`, {})
async function call(id, marker, name, args) {
  pending.set(marker, { name, args })
  await api(`session/${id}/prompt`, { text: marker })
  await wait(id)
  const history = await api(`session/${id}/message`)
  const result = history.flatMap((m) => m.content ?? []).find((p) => p.id === `call_${marker}`)
  assert.equal(
    result?.state.status,
    'completed',
    JSON.stringify(result?.state ?? history.at(-1)).slice(0, 750),
  )
  return result.state.content[0].text
}
const dispatch = async (id, marker, directory, title, agent = 'crew-coordinator', model) => {
  const input = { agent, model, directory, title, prompt: 'Inspect fixture.' }
  const text = await call(id, marker, 'execute', {
    code: `return await tools.opencode.session.create(${JSON.stringify(input)})`,
  })
  const target = JSON.parse(text).sessionID
  await wait(target)
  return target
}
const board = async (sessionID) =>
  loadPermissions((await api('rpc/crew/board', { input: { sessionID } })).roots, (path, directory) =>
    api(path.slice(5), undefined, directory),
  )
const timeout = setTimeout(() => server?.kill('SIGKILL'), 90000)
try {
  panelChecks()
  await sidebarChecks()
  await fetchChecks()
  const storage = storageFixture(root)
  const faults = pendingReadFixture({ root, plugin: storage.plugin })
  mkdirSync(bin, { recursive: true })
  writeFileSync(
    join(bin, 'opencode'),
    '#!/bin/sh\nprintf \'%s\\n\' "$*" >> "$OPENCODE_STUB_LOG"\nif [ -f "$OPENCODE_STUB_FAIL" ]; then\n  printf \'%s\\n\' "stub pstack add failed" >&2\n  exit 1\nfi\n',
  )
  chmodSync(join(bin, 'opencode'), 0o755)
  for (const dir of [home, other]) execFileSync('git', ['init', '-q', dir])
  mkdirSync(config + '/agents', { recursive: true })
  writeFileSync(
    `${config}/agents/reference.md`,
    '---\nmode: primary\ndescription: Fixture\n---\nLocal test only.',
  )
  writeFileSync(
    config + '/opencode.json',
    JSON.stringify({
      plugins: [storage.plugin],
      model: 'fixture/local',
      permissions: [{ action: 'read', resource: 'private.txt', effect: 'deny' }],
      providers: {
        google: {
          env: ['CREW_TEST'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: `http://127.0.0.1:${model.address().port}/v1` },
          models: { 'gemini-4-neon': {} },
        },
        fixture: {
          env: ['CREW_TEST'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: `http://127.0.0.1:${model.address().port}/v1` },
          models: { local: {}, other: { variants: [{ id: 'high' }, { id: 'low' }] } },
        },
      },
    }),
  )
  await start()
  const emptyLead = await create('Empty Crew board')
  const modelRequests = () => modelRequestCount
  await emptyProjectChecks({ api, home, emptyLead, modelRequests })
  checkFreshStorage(storage)
  const emptyBoard = await api('rpc/crew/board', { input: { sessionID: emptyLead } })
  assert.deepEqual(Object.keys(emptyBoard).sort(), ['handoffs', 'olderCount', 'project', 'roots'])
  const agents = await api('agent')
  const role = (id) => agents.find((agent) => agent.id === id)
  for (const [name, legacy] of [
    ['crew-lead', 'op-x'],
    ['crew-coordinator', 'op-orchestrator'],
  ]) {
    const agent = role(name)
    assert.ok(agent, `${name} missing`)
    assert.equal(agent.mode, 'primary')
    assert.equal(agent.hidden, false)
    assert.equal(role(legacy), undefined)
    assert.deepEqual(agent.permissions, role('reference').permissions)

    const text = readFileSync(resolve(import.meta.dirname, `../prompts/${name}.md`), 'utf8').trim()
    assert.equal(
      agent.system,
      text.replace('{{checkin}}', resolve(import.meta.dirname, '../prompts/crew-checkin.md')),
    )
  }
  assert.deepEqual(role('crew-lead').model, { providerID: 'google', id: 'gemini-4-neon' })
  assert.equal(role('crew-coordinator').model, undefined)
  const commands = await api('command')
  assert.equal(commands.filter((c) => c.name === 'crew-checkin').length, 1)
  assert.ok(!commands.some((c) => c.name === 'op-checkin'))
  assert.equal(commands.filter((c) => c.name === 'setup-crew').length, 1)
  async function eventually(read) {
    for (let n = 0; n < 80; n++) {
      const value = await read()
      if (value) return value
      await delay(50)
    }
    assert.fail('Timed out waiting for Crew setup')
  }
  const settings = async () => (await api('agent')).filter((a) => a.id.startsWith('crew-'))
  const remoteLead = async () => (await api('agent', undefined, other)).find((a) => a.id === 'crew-lead')
  assert.deepEqual(await eventually(async () => (await remoteLead())?.model), role('crew-lead').model)
  const promptID = await create('Configure Crew prompt', 'reference')
  await api(`session/${promptID}/command`, { name: 'setup-crew', text: 'fixture' })
  await wait(promptID)
  assert.deepEqual(await api(`session/${promptID}/form`), [])
  const setupMessage = (await api(`session/${promptID}/message`)).find((m) => m.type === 'user')
  assert.match(setupMessage.text, /Configure the Crew lead and coordinator models/)
  assert.match(setupMessage.text, /Filter: fixture/)
  assert.match(setupMessage.text, /crew_models/)
  assert.equal(readFileSync(stubLog, 'utf8').trim(), 'plugin add github:0xRichardH/opencode-pstack')
  console.log('Verified /setup-crew adds pstack when absent and prompts the agent without a model-picker form')

  writeFileSync(stubLog, '')
  writeFileSync(stubFail, '')
  const failedID = await create('Failed Crew setup', 'reference')
  let failure
  try {
    await api(`session/${failedID}/command`, { name: 'setup-crew', text: 'fixture' })
  } catch (error) {
    failure = error
  }
  assert.ok(failure, 'Failed pstack add should fail /setup-crew')
  assert.match(String(failure.message), /Failed to add the pstack plugin/)
  assert.match(String(failure.message), /stub pstack add failed/)
  assert.equal(readFileSync(stubLog, 'utf8').trim(), 'plugin add github:0xRichardH/opencode-pstack')
  const failedMessages = await api(`session/${failedID}/message`)
  assert.ok(
    !failedMessages.some(
      (message) => message.type === 'user' && message.text.includes('Configure the Crew lead and coordinator models'),
    ),
  )
  rmSync(stubFail)
  writeFileSync(stubLog, '')
  console.log('Verified /setup-crew stops and surfaces a failed pstack add without model setup')

  const cancelID = await create('Cancel Crew setup', 'reference')
  pending.set('Filter: fixture', [
    {
      id: 'call_cancel_read',
      name: 'execute',
      args: { code: 'return await tools.crew_models({})' },
    },
    {
      id: 'call_cancel_question',
      name: 'question',
      args: {
        questions: [
          {
            question: 'Accept the proposed Crew models?',
            header: 'Crew models',
            options: [
              { label: 'Accept', description: 'Save the proposed models' },
              { label: 'Cancel', description: 'Leave Crew models unchanged' },
            ],
          },
        ],
      },
    },
  ])
  await api(`session/${cancelID}/command`, { name: 'setup-crew', text: 'fixture' })
  const cancelQuestion = await eventually(async () => (await api(`session/${cancelID}/form`))[0])
  assert.ok(!cancelQuestion.fields.some((field) => field.key === 'lead' || field.key === 'coordinator'))
  await api(`session/${cancelID}/form/${cancelQuestion.id}/reply`, {
    answer: { [cancelQuestion.fields[0].key]: 'Cancel' },
  })
  await wait(cancelID)
  const afterCancel = await settings()
  assert.deepEqual(afterCancel.find((a) => a.id === 'crew-lead').model, {
    providerID: 'google',
    id: 'gemini-4-neon',
  })
  assert.equal(afterCancel.find((a) => a.id === 'crew-coordinator').model, undefined)
  console.log('Verified question-tool cancellation leaves Crew models unchanged')

  const setupID = await create('Configure Crew', 'reference')
  pending.set('Filter: fixture', [
    {
      id: 'call_setup_read',
      name: 'execute',
      args: { code: 'return await tools.crew_models({})' },
    },
    {
      id: 'call_setup_question',
      name: 'question',
      args: {
        questions: [
          {
            question: 'Accept the proposed Crew models?',
            header: 'Crew models',
            options: [
              {
                label: 'Accept',
                description: 'Save fixture/other#high and fixture/local#low',
              },
              { label: 'Cancel', description: 'Leave Crew models unchanged' },
            ],
          },
        ],
      },
    },
    {
      id: 'call_setup_save',
      name: 'execute',
      args: {
        code: `return await tools.crew_models({ lead: 'fixture/other#high', coordinator: 'fixture/local#low', expected: { lead: 'google/gemini-4-neon', coordinator: 'Routing rule' } })`,
      },
    },
  ])
  await api(`session/${setupID}/command`, { name: 'setup-crew', text: 'fixture' })
  const setupQuestion = await eventually(async () => (await api(`session/${setupID}/form`))[0])
  assert.ok(!setupQuestion.fields.some((field) => field.key === 'lead' || field.key === 'coordinator'))
  await api(`session/${setupID}/form/${setupQuestion.id}/reply`, {
    answer: { [setupQuestion.fields[0].key]: 'Accept' },
  })
  await wait(setupID)
  const setupParts = (await api(`session/${setupID}/message`)).flatMap((m) => m.content ?? [])
  const readResult = setupParts.find((part) => part.id === 'call_setup_read')
  assert.equal(readResult?.state.status, 'completed')
  const readText = readResult.state.content.map((part) => part.text ?? '').join('')
  assert.match(readText, /fixture\/other/)
  assert.match(readText, /high/)
  assert.match(readText, /Routing rule/)
  const saveResult = setupParts.find((part) => part.id === 'call_setup_save')
  assert.equal(saveResult?.state.status, 'completed')
  const saveText = saveResult.state.content.map((part) => part.text ?? '').join('')
  assert.match(saveText, /saved/)
  assert.match(saveText, /fixture\/local#low/)
  async function verifySetup() {
    const updated = await eventually(async () => {
      const roles = await settings()
      return roles.some((a) => a.model?.variant === 'high') && roles
    })
    const main = updated.find((a) => a.id === 'crew-lead')
    assert.deepEqual(main.model, { providerID: 'fixture', id: 'other', variant: 'high' })
    assert.ok(main.system.includes('fixture/local#low'))
    assert.deepEqual(updated.find((a) => a.id === 'crew-coordinator').model, {
      providerID: 'fixture',
      id: 'local',
      variant: 'low',
    })
  }
  await verifySetup()
  await eventually(async () => (await remoteLead())?.model?.variant === 'high')
  const invalidID = await create('Invalid Crew setup', 'reference')
  const badLead = await call(invalidID, 'bad-lead', 'execute', {
    code: `return await tools.crew_models({ lead: 'fixture/other#missing', coordinator: 'Routing rule', expected: { lead: 'fixture/other#high', coordinator: 'fixture/local#low' } })`,
  })
  assert.match(badLead, /Invalid Crew lead model/)
  const stale = await call(invalidID, 'stale-save', 'execute', {
    code: `return await tools.crew_models({ lead: 'fixture/local', coordinator: 'Routing rule', expected: { lead: 'google/gemini-4-neon', coordinator: 'Routing rule' } })`,
  })
  assert.match(stale, /Models or settings changed/)
  await verifySetup()
  const resetCoord = await call(invalidID, 'reset-coord', 'execute', {
    code: `return await tools.crew_models({ lead: 'fixture/other#high', coordinator: 'Routing rule', expected: { lead: 'fixture/other#high', coordinator: 'fixture/local#low' } })`,
  })
  assert.match(resetCoord, /Routing rule/)
  await eventually(async () => {
    const roles = await settings()
    return roles.find((a) => a.id === 'crew-coordinator')?.model === undefined && roles
  })
  assert.match((await settings()).find((a) => a.id === 'crew-lead').system, /openai\/gpt-6\.3-astra#medium/)
  const restoreCoord = await call(invalidID, 'restore-coord', 'execute', {
    code: `return await tools.crew_models({ lead: 'fixture/other#high', coordinator: 'fixture/local#low', expected: { lead: 'fixture/other#high', coordinator: 'Routing rule' } })`,
  })
  assert.match(restoreCoord, /fixture\/local#low/)
  await verifySetup()
  console.log('Verified agent-driven model setup, question confirmation, validation, routing-rule reset and agent reload')
  const leadID = await create('Crew planning')
  const instructions = (await remoteLead()).system
  const assignmentModel = instructions.match(/Resolve the `crew-coordinator` model as (\S+)/)[1]
  const ownerID = await dispatch(
    leadID,
    'independent',
    other,
    'Continuing assignment',
    'crew-coordinator',
    assignmentModel,
  )
  assert.deepEqual((await api('session/' + ownerID)).model, {
    providerID: 'fixture',
    id: 'local',
    variant: 'low',
  })
  await call(ownerID, 'report', 'execute', {
    code: `return await tools.opencode.session.prompt({sessionID:${JSON.stringify(leadID)},text:'Owner ready',queue:true})`,
  })
  await wait(leadID)
  const callback = (await api(`session/${leadID}/message`)).find((m) => m.text === 'Owner ready')
  assert.equal(callback.metadata.sessionOrigin.sessionID, ownerID)
  const checkin = readFileSync(resolve(import.meta.dirname, '../prompts/crew-checkin.md'), 'utf8').trim()
  async function checkIn(id, name, expected, agent) {
    const before = await board(id)
    await api(`session/${id}/command`, { name, text: '' })
    await wait(id)
    const messages = await api(`session/${id}/message`)
    assert.equal(messages.find((m) => m.type === 'user').text.trim(), expected)
    const current = await api(`session/${id}`)
    assert.equal(current.agent, agent)
    if (agent === 'crew-lead')
      assert.deepEqual(current.model, { providerID: 'fixture', id: 'other', variant: 'high' })
    assert.equal(current.outcome, 'succeeded')
    assert.deepEqual(await api(`session?parentID=${id}`), [])
    assert.deepEqual(await board(id), before)
  }
  await checkIn(leadID, 'crew-checkin', checkin, 'crew-lead')
  console.log('Verified standalone plugin roles, permissions, callback and in-thread check-in')
  await stop()
  for (const id of ['op-x', 'op-orchestrator'])
    writeFileSync(
      `${config}/agents/${id}.md`,
      `---\nmode: primary\ndescription: Original ${id}\n---\nOriginal ${id}`,
    )
  mkdirSync(config + '/commands')
  writeFileSync(
    `${config}/commands/op-checkin.md`,
    '---\nagent: op-x\nsubagent: false\n---\nOriginal check-in',
  )
  const pstackFixture = join(root, 'pstack-fixture')
  mkdirSync(pstackFixture, { recursive: true })
  writeFileSync(
    join(pstackFixture, 'package.json'),
    JSON.stringify({
      name: 'opencode-pstack',
      version: '0.15.51',
      type: 'module',
      exports: { '.': './index.ts' },
    }),
  )
  writeFileSync(
    join(pstackFixture, 'index.ts'),
    "export default { id: 'opencode-pstack', async setup() { throw new Error('broken pstack fixture') } }\n",
  )
  const currentConfig = JSON.parse(readFileSync(config + '/opencode.json', 'utf8'))
  writeFileSync(
    config + '/opencode.json',
    JSON.stringify({ ...currentConfig, plugins: [resolve(import.meta.dirname, '..'), pstackFixture] }),
  )
  await start()
  await eventually(async () =>
    (await api('plugin')).some(
      (plugin) => plugin.source?.type === 'local' && plugin.source.path === pstackFixture && plugin.state.status === 'failed',
    ),
  )
  writeFileSync(stubLog, '')
  const brokenPstackID = await create('Crew setup with broken pstack', 'reference')
  let brokenFailure
  try {
    await api(`session/${brokenPstackID}/command`, { name: 'setup-crew', text: '' })
  } catch (error) {
    brokenFailure = error
  }
  assert.ok(brokenFailure, 'Failed pstack plugin should block /setup-crew')
  assert.match(String(brokenFailure.message), /The pstack plugin failed to load/)
  assert.match(String(brokenFailure.message), /broken pstack fixture/)
  assert.equal(readFileSync(stubLog, 'utf8'), '')
  console.log('Verified /setup-crew stops and surfaces a failed pstack plugin without re-adding')
  await stop()
  writeFileSync(join(pstackFixture, 'index.ts'), "export default { id: 'pstack-fixture', async setup() {} }\n")
  await start()
  await eventually(async () =>
    (await api('plugin')).some((plugin) => plugin.id === 'pstack-fixture' && plugin.state.status === 'active'),
  )
  writeFileSync(stubLog, '')
  const presentID = await create('Crew setup with pstack present', 'reference')
  await api(`session/${presentID}/command`, { name: 'setup-crew', text: '' })
  await wait(presentID)
  assert.equal(readFileSync(stubLog, 'utf8'), '')
  const presentMessage = (await api(`session/${presentID}/message`)).find((message) => message.type === 'user')
  assert.match(presentMessage.text, /Configure the Crew lead and coordinator models/)
  console.log('Verified /setup-crew does not add pstack when already active')
  await verifySetup()
  const combined = await api('agent')
  for (const id of ['op-x', 'op-orchestrator']) {
    const agent = combined.find((item) => item.id === id)
    assert.equal(agent.system.trim(), `Original ${id}`)
    assert.equal(agent.hidden, false)
  }
  const original = await create('Original planning', 'op-x')
  const originalOwner = await dispatch(original, 'original', home, 'Continuing assignment', 'op-orchestrator')
  await dispatch(original, 'wrongCoordinator', home, 'Continuing assignment')
  await dispatch(leadID, 'wrongOwner', home, 'Continuing assignment', 'op-orchestrator')
  await checkIn(original, 'op-checkin', 'Original check-in', 'op-x')
  await checkIn(leadID, 'crew-checkin', checkin, 'crew-lead')
  async function verifyPairs() {
    assert.deepEqual(
      (await board(original)).map((row) => row.id),
      [originalOwner],
    )
    assert.deepEqual(
      (await board(leadID)).map((row) => row.id),
      [ownerID],
    )
  }
  await verifyPairs()
  console.log('Verified independent command bodies, owner pairs and cross-pair decoys')
  const fixtureProjects = await projectChecks({ api, call, create, dispatch, wait, home, other, modelRequests })
  const { a, b, first, second, decoy, stray } = fixtureProjects
  assert.equal((await api('session/' + first)).parentID, undefined)
  await call(a, 'mention', 'execute', {
    code: `return await tools.opencode.session.prompt({sessionID:${JSON.stringify(stray)}, text:'Please follow up.', queue:true})`,
  })
  await call(first, 'worker', 'subagent', {
    description: 'Verify citations',
    agent: 'general',
    prompt: 'Check citations.',
  })
  const [child] = await api(`session?parentID=${first}`)
  await wait(child.id)
  assert.equal(child.parentID, first)
  async function verify() {
    for (const sessionID of [a, b]) {
      const { roots } = await api('rpc/crew/board', { input: { sessionID } })
      assert.equal(roots[0].permissions, null)
      const unavailable = await loadPermissions(roots, async () => {
        throw new Error('Disconnected')
      })
      assert.equal(unavailable[0].permissions, null)
    }
    const rows = await board(a)
    assert.deepEqual(
      rows.map((r) => r.id),
      [first],
    )
    assert.deepEqual(
      rows[0].children.map((r) => r.id),
      [child.id],
    )
    assert.equal(rows[0].directory, other)
    assert.equal(rows[0].forms, 0)
    assert.equal(rows[0].permissions, 0)
    assert.deepEqual(
      (await board(b)).map((r) => r.id),
      [second],
    )
    assert.deepEqual(await board(decoy), [])
  }
  await verify()
  console.log('Verified nested dispatch, separate mains, projects, decoy and native child')
  await pendingChecks({ api, pending, board, a, first, wait })
  console.log('Verified cross-project question and permission lifecycle')
  const captureProjects = await projectLifecycleChecks({ api, call, wait, home, other, modelRequests, ...fixtureProjects })
  await api(`session/${a}/compact`, {})
  await wait(a)
  assert.ok(
    (await api(`session/${a}/message`)).some((m) => m.type === 'compaction' && m.status === 'completed'),
  )
  await verify()
  console.log('Verified compaction')
  const verifyProjectRestart = await captureProjects(child.id)
  await stop()
  currentConfig.plugins = [faults.plugin, pstackFixture]
  writeFileSync(config + '/opencode.json', JSON.stringify(currentConfig))
  storage.configure({ remove: ['schemaVersion'] })
  await start()
  const adopted = storage.read()
  assert.deepEqual(adopted.after, adopted.original)
  assert.deepEqual(adopted.after, { ...adopted.before, schemaVersion: 2 })
  storage.configure({})
  await eventually(async () => (await api('plugin', undefined, other)).some((plugin) =>
    plugin.id === 'crew' && plugin.state.status === 'active',
  ))
  const verifyReopenedRestart = await verifyProjectRestart(adopted)
  await verify()
  await verifyPairs()
  console.log('Verified restart')
  const nested = await nestedPendingChecks({ api, pending, call, a, first, child, other, wait, faults })
  for (let i = 0; i < 51; i++) await api('session', { parentID: first, title: 'Another worker' })
  const [assignment] = await board(a)
  assert.equal(assignment.children.length, 52)
  const worker = assignment.children.find((row) => row.id === child.id)
  assert.equal(worker.children[0].id, nested.id)
  assert.equal(worker.children[0].outcome, 'succeeded')
  console.log('Verified nested and paginated workers')
  await projectReviewNativeChecks({ api, pending, a, first, worker: nested, other, wait, faults })

  const orderedLead = await create('Ordering and unavailable check')
  const olderRoot = await dispatch(orderedLead, 'older-root', home, 'Older task')
  await delay(50)
  const newerRoot = await dispatch(orderedLead, 'newer-root', home, 'Newer task')
  const deletedRoot = await dispatch(orderedLead, 'deleted-root', home, 'Deleted task')
  await api(`session/${deletedRoot}`, undefined, home, 'DELETE')
  const orderedRows = await board(orderedLead)
  assert.deepEqual(
    orderedRows.map((row) => row.id),
    [newerRoot, olderRoot, deletedRoot],
  )
  assert.equal(orderedRows[2].title, 'Session unavailable')
  assert.equal(orderedRows[2].directory, '')
  assert.equal(orderedRows[2].forms, null)
  assert.equal(orderedRows[2].permissions, null)
  console.log('Verified deterministic board ordering and unavailable root handling')

  const resetDefault = await call(orderedLead, 'reset-default-lead', 'execute', {
    code: `return await tools.crew_models({ lead: 'google/gemini-4-neon', coordinator: 'Routing rule', expected: { lead: 'fixture/other#high', coordinator: 'fixture/local#low' } })`,
  })
  assert.match(resetDefault, /google\/gemini-4-neon/)
  await stop()
  const withoutGoogle = JSON.parse(readFileSync(config + '/opencode.json', 'utf8'))
  delete withoutGoogle.providers.google
  withoutGoogle.plugins = [storage.plugin, pstackFixture]
  writeFileSync(config + '/opencode.json', JSON.stringify(withoutGoogle))
  await start()
  await eventually(async () => (await api('plugin', undefined, other)).some((plugin) =>
    plugin.id === 'crew' && plugin.state.status === 'active',
  ))
  await verifyReopenedRestart()
  const fallbackRoles = await settings()
  assert.equal(fallbackRoles.find((a) => a.id === 'crew-lead').model, undefined)
  assert.equal(fallbackRoles.find((a) => a.id === 'crew-coordinator').model, undefined)
  const fallbackThread = await create('Unavailable default lead fallback', 'reference')
  await api(`session/${fallbackThread}/command`, { name: 'crew-checkin', text: '' })
  await wait(fallbackThread)
  const fallbackSession = await api(`session/${fallbackThread}`)
  assert.equal(fallbackSession.agent, 'crew-lead')
  assert.equal(fallbackSession.outcome, 'succeeded')
  console.log('Verified graceful fallback when default lead model is not enabled')

  await olderChecks({ api, create, dispatch, home, other, pending, wait, eventually })
  console.log('Verified older assignment limits and live activity, form, and permission changes')
  await storageChecks({ storage, start, stop, api, sessionID: b, ownerID: second })
} finally {
  clearTimeout(timeout)
  await stop()
  model.closeAllConnections()
  model.close()
  rmSync(root, { recursive: true, force: true })
}
