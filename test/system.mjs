import { loadPermissions } from '../gui/row.ts'
import { pendingChecks } from './pending.mjs'
import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'

const root = mkdtempSync(join(tmpdir(), 'crew-'))
const config = join(root, 'config/opencode')
const home = join(root, 'studio')
const other = join(root, 'library')
const pending = new Map()
const model = createServer(async (req, res) => {
  let body = ''
  for await (const part of req) body += part
  const input = JSON.parse(body)
  const marker = [...pending.keys()].find((key) => JSON.stringify(input.messages).includes(key))
  const tool = pending.get(marker)
  let delta = { role: 'assistant', content: 'Local test response.' }
  if (JSON.stringify(input.messages).includes('## Objective'))
    delta.content =
      '## Objective\n- Check the fixture.\n\n## Work State\n### Completed\n- Created an assignment.\n\n## Next Move\n- Inspect the board.'
  let finish = 'stop'
  if (tool && input.tools?.some((t) => t.function.name === tool.name)) {
    pending.delete(marker)
    delta = {
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: `call_${marker}`,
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
  PATH: process.env.PATH,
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
async function api(path, body) {
  const response = await fetch(address + '/api/' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      authorization: `Basic ${Buffer.from('opencode:' + password).toString('base64')}`,
      'content-type': 'application/json',
      'x-opencode-directory': home,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const text = await response.text()
  assert.ok(response.ok, `${path}: ${response.status} ${text.slice(0, 500)}`)
  if (path.startsWith('rpc/')) return JSON.parse(text).output
  if (text) return JSON.parse(text).data
}
async function start() {
  server = spawn('opencode', ['serve', '--hostname', '127.0.0.1', '--port', '0'], {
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
    const plugin = (await api('plugin')).find((x) => x.id === 'crew')
    if (plugin?.state.status === 'active') return
    if (plugin?.state.status === 'failed') assert.fail(JSON.stringify(plugin))
    await delay(100)
  }
  assert.fail('Crew did not activate')
}
const create = async (title, agent = 'op-x') =>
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
const dispatch = async (id, marker, directory, title) => {
  const input = { agent: 'op-orchestrator', directory, title, prompt: 'Inspect fixture.' }
  const text = await call(id, marker, 'execute', {
    code: `return await tools.opencode.session.create(${JSON.stringify(input)})`,
  })
  const target = JSON.parse(text).sessionID
  await wait(target)
  return target
}
const board = async (sessionID) =>
  loadPermissions((await api('rpc/crew/board', { input: { sessionID } })).roots, (path) => api(path.slice(5)))
const timeout = setTimeout(() => server?.kill('SIGKILL'), 90000)
try {
  for (const dir of [home, other]) execFileSync('git', ['init', '-q', dir])
  mkdirSync(config + '/agents', { recursive: true })
  for (const id of ['op-x', 'op-orchestrator'])
    writeFileSync(
      `${config}/agents/${id}.md`,
      '---\nmode: primary\ndescription: Fixture\n---\nLocal test only.',
    )
  writeFileSync(
    config + '/opencode.json',
    JSON.stringify({
      plugins: [resolve(import.meta.dirname, '..')],
      model: 'fixture/local',
      providers: {
        fixture: {
          env: ['CREW_TEST'],
          package: '@opencode/ai/providers/openai-compatible',
          settings: { baseURL: `http://127.0.0.1:${model.address().port}/v1` },
          models: { local: {} },
        },
      },
    }),
  )
  await start()
  const title = 'Review the release notes'
  const a = await create('Studio planning')
  const b = await create('Other planning')
  const decoy = await create(title, 'op-orchestrator')
  const first = await dispatch(a, 'notes', other, title)
  assert.equal((await api('session/' + first)).parentID, undefined)
  const stray = await dispatch(decoy, 'stray', home, title)
  await call(a, 'mention', 'execute', {
    code: `return await tools.opencode.session.prompt({sessionID:${JSON.stringify(stray)}, text:'Please follow up.', queue:true})`,
  })
  const second = await dispatch(b, 'private', home, title)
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
  await api(`session/${a}/compact`, {})
  await wait(a)
  assert.ok(
    (await api(`session/${a}/message`)).some((m) => m.type === 'compaction' && m.status === 'completed'),
  )
  await verify()
  console.log('Verified compaction')
  await stop()
  await start()
  await verify()
  console.log('Verified restart')
  const nested = await api('session', { parentID: child.id, title: 'Nested worker' })
  for (let i = 0; i < 51; i++) await api('session', { parentID: first, title: 'Another worker' })
  const [assignment] = await board(a)
  assert.equal(assignment.children.length, 52)
  const worker = assignment.children.find((row) => row.id === child.id)
  assert.equal(worker.children[0].id, nested.id)
  assert.equal(worker.children[0].outcome, null)
  console.log('Verified nested and paginated workers')
} finally {
  clearTimeout(timeout)
  await stop()
  model.closeAllConnections()
  model.close()
  rmSync(root, { recursive: true, force: true })
}
