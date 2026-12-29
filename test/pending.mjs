import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { countPending, loadPermissions, rowStatus } from '../gui/row.ts'

async function until(check, label) {
  for (let i = 0; i < 100; i++) {
    const value = await check()
    if (value) return value
    await delay(100)
  }
  assert.fail(`Timed out waiting for ${label}`)
}

export async function pendingChecks({ api, pending, board, a, first, wait }) {
  const questionMarker = 'pending-question'
  pending.set(questionMarker, {
    name: 'question',
    args: {
      questions: [
        {
          question: 'Confirm pending form?',
          header: 'Pending form',
          options: [
            { label: 'Yes', description: 'Continue' },
            { label: 'No', description: 'Stop' },
          ],
        },
      ],
    },
  })
  await api(`session/${first}/prompt`, { text: questionMarker })
  const [form] = await until(async () => {
    const forms = await api(`session/${first}/form`)
    return forms.length ? forms : null
  }, 'question form')
  assert.equal(form.sessionID, first)
  let rows = await board(a)
  assert.deepEqual(
    rows.map((row) => row.id),
    [first],
  )
  assert.equal(rows[0].forms, 1)
  assert.equal(rows[0].permissions, 0)
  assert.ok(rows[0].children.every((child) => child.forms === 0 && child.permissions === 0))
  await api(`session/${first}/form/${form.id}/reply`, { answer: { [form.fields[0].key]: 'Yes' } })
  await wait(first)
  assert.deepEqual(await api(`session/${first}/form`), [])
  rows = await board(a)
  assert.equal(rows[0].forms, 0)
  assert.equal(rows[0].permissions, 0)
  const answered = (await api(`session/${first}/message`))
    .flatMap((message) => message.content ?? [])
    .find((part) => part.id === `call_${questionMarker}`)
  assert.equal(answered?.state.status, 'completed')

  const permissionMarker = 'pending-permission'
  const envPath = `${rows[0].directory}/pending.env`
  pending.set(permissionMarker, {
    name: 'execute',
    args: { code: `return await tools.read({path:${JSON.stringify(envPath)}})` },
  })
  await api(`session/${first}/prompt`, { text: permissionMarker })
  const [permission] = await until(async () => {
    const list = await api(`session/${first}/permission`)
    return list.length ? list : null
  }, 'permission request')
  assert.equal(permission.sessionID, first)
  assert.equal(permission.action, 'read')
  assert.ok(permission.resources.some((resource) => resource.endsWith('.env')))
  rows = await board(a)
  assert.equal(rows[0].forms, 0)
  assert.equal(rows[0].permissions, 1)
  assert.ok(rows[0].children.every((child) => child.forms === 0 && child.permissions === 0))
  await api(`session/${first}/permission/${permission.id}/reply`, {
    decision: 'reject',
    message: 'Pending check complete',
  })
  await wait(first)
  assert.deepEqual(await api(`session/${first}/permission`), [])
  rows = await board(a)
  assert.equal(rows[0].forms, 0)
  assert.equal(rows[0].permissions, 0)
  const rejected = (await api(`session/${first}/message`))
    .flatMap((message) => message.content ?? [])
    .find((part) => part.id === `call_${permissionMarker}`)
  assert.equal(rejected?.state.status, 'completed')
}

export function pendingReadFixture({ root, plugin }) {
  const directory = join(root, 'crew-pending-fixture')
  const faultFile = join(directory, 'fault.json')
  mkdirSync(directory)
  writeFileSync(faultFile, '{}')
  writeFileSync(join(directory, 'package.json'), JSON.stringify({
    name: 'crew-pending-fixture', version: '1.0.0', type: 'module', exports: './index.ts',
  }))
  writeFileSync(join(directory, 'index.ts'), `
import { readFileSync } from 'node:fs'
import crew from ${JSON.stringify(join(plugin, 'index.ts'))}

function fail(kind, id) {
  const fault = JSON.parse(readFileSync(${JSON.stringify(faultFile)}, 'utf8'))
  if (fault[kind] === id) throw new Error('Fixture ' + kind + ' read failed')
}

export default {
  ...crew,
  async setup(ctx) {
    const { session, permission } = ctx
    return crew.setup({
      ...ctx,
      session: {
        ...session,
        async list(input) {
          fail('children', input.parentID)
          return session.list(input)
        },
        form: {
          ...session.form,
          async list(input) {
            fail('forms', input.sessionID)
            return session.form.list(input)
          },
        },
      },
      permission: {
        ...permission,
        async list(input) {
          fail('permissions', input.sessionID)
          return permission.list(input)
        },
      },
    })
  },
}
`)
  return { plugin: directory, set: (fault = {}) => writeFileSync(faultFile, JSON.stringify(fault)) }
}

export async function nestedPendingChecks({ api, pending, call, a, first, child, other, wait, faults }) {
  const worker = await api('session', { parentID: child.id, title: 'Nested worker' }, other)
  assert.equal(worker.parentID, child.id)
  const sessionPath = `session/${worker.id}`
  const read = (path) => api(path, undefined, other)
  const state = async (fault) => {
    faults.set(fault)
    try {
      const raw = await api('rpc/crew/board', { input: { sessionID: a, includeOlder: true } })
      const [assignment] = await loadPermissions(raw.roots, async (path, directory) => {
        if (path === `/api/session/${fault?.permissions}/permission`) throw new Error('Fixture permission route unavailable')
        return api(path.slice(5), undefined, directory)
      })
      const activePath = fault?.activity ? 'session/fixture-active-unavailable' : 'session/active'
      const active = await read(activePath).catch(() => null)
      return { assignment, active, count: countPending(assignment) }
    } finally {
      faults.set()
    }
  }

  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const activity = 'projects-active-grandchild'
  pending.set(activity, () => {
    started.resolve()
    return release.promise
  })
  try {
    await api(`${sessionPath}/prompt`, { text: activity }, other)
    await Promise.race([started.promise, wait(worker.id).then(() => assert.fail('Nested worker never reached the model'))])
    const live = await state()
    assert.equal(live.assignment.id, first)
    assert.equal(live.assignment.outcome, 'succeeded')
    assert.equal(live.assignment.children[0].children[0].id, worker.id)
    assert.equal(live.active[first], undefined)
    assert.equal(live.active[child.id], undefined)
    assert.equal(live.active[worker.id]?.type, 'running')
    assert.equal(rowStatus(live.assignment, live.active, true).text, 'Running')
    const unavailable = await state({ activity: true })
    assert.equal(unavailable.active, null)
    assert.equal(rowStatus(unavailable.assignment, unavailable.active, true).text, 'Unknown')
    assert.equal(rowStatus((await state()).assignment, live.active, true).text, 'Running')

    const form = await api(`session/${first}/form`, {
      title: 'Known request on the assignment',
      fields: [{ key: 'answer', type: 'string', required: true }],
    }, other)
    try {
      for (const [kind, target] of [['forms', child.id], ['permissions', child.id], ['children', worker.id]]) {
        const incomplete = await state({ [kind]: target })
        assert.deepEqual(incomplete.count, { own: 1, children: 0, total: 1, complete: false }, kind)
        assert.equal(rowStatus(incomplete.assignment, incomplete.active, true).text, 'Waiting')
        const recovered = await state()
        assert.deepEqual(recovered.count, { own: 1, children: 0, total: 1, complete: true }, kind)
        assert.equal(recovered.active[worker.id]?.type, 'running')
      }
    } finally {
      await api(`session/${first}/form/${form.id}/reply`, { answer: { answer: 'Done' } }, other)
    }
  } finally {
    release.resolve()
  }
  await wait(worker.id)
  assert.deepEqual((await state()).count, { own: 0, children: 0, total: 0, complete: true })
  console.log('Verified folded grandchild activity and independent activity, form, permission, and worker read failures against the isolated server')

  const id = 'project-worker-read-choice'
  const decision = (sessionID, marker, input) => call(sessionID, marker, 'execute', {
    code: `return await tools.crew_report(${JSON.stringify({ id, ...input })})`,
  }).then(JSON.parse)
  const question = 'Should the worker read the fixture file if authorized?'
  assert.equal((await decision(first, 'project-worker-read-ask', {
    action: 'ask', sessionID: a, question, choices: ['Proceed if authorized', 'Skip the read'],
  })).ok, true)
  await wait(a)
  assert.equal((await decision(a, 'project-worker-read-escalate', {
    action: 'escalate', ownerID: first, revision: 1, basis: 'The optional source needs your decision.',
  })).ok, true)
  const answer = { sessionID: a, ownerID: first, id, revision: 2, action: 'answer', choice: 0 }
  const answerRpc = () => api('rpc/crew/decision', { input: answer })
  assert.equal((await answerRpc()).ok, true)
  await wait(first)
  const receipts = async () => (await read(`session/${first}/message`)).filter((message) =>
    message.type === 'user' && message.text.includes(`"id":"${id}"`) && message.text.includes('Proceed if authorized'),
  )
  const [receipt, ...duplicates] = await receipts()
  assert.deepEqual(duplicates, [])
  assert.equal(receipt.metadata?.sessionOrigin?.sessionID, a)

  const marker = 'projects-nested-protected-read'
  const file = join(other, 'nested-worker.env')
  const protectedText = 'CREW_FIXTURE_NESTED_DENIED=74602'
  writeFileSync(file, protectedText)
  pending.set(marker, { name: 'execute', args: { code: `return await tools.read({path:${JSON.stringify(file)}})` } })
  const permissionPath = `${sessionPath}/permission`
  await api(`${sessionPath}/prompt`, { text: marker }, other)
  const [permission] = await until(async () => {
    const list = await read(permissionPath)
    return list.length ? list : null
  }, 'permission request on the exact nested worker')
  assert.equal(permission.sessionID, worker.id)
  assert.equal(permission.action, 'read')
  assert.ok(permission.resources.some((resource) => resource.endsWith('nested-worker.env')))
  assert.deepEqual(await read(`session/${first}/permission`), [])
  assert.deepEqual(await read(`session/${child.id}/permission`), [])
  const gated = await state()
  assert.deepEqual(gated.count, { own: 0, children: 1, total: 1, complete: true })
  assert.equal(gated.assignment.children[0].children[0].permissions, 1)
  assert.equal(rowStatus(gated.assignment, gated.active, true).text, 'Waiting')
  await api(`session/${a}/command`, { name: 'crew-checkin', text: '' })
  await wait(a)
  assert.deepEqual(await read(permissionPath), [permission])
  const checkin = (await api(`session/${a}/message`)).find((message) => message.type === 'user' && message.text.includes('/crew-checkin'))
  assert.match(checkin.text, /worker|descendant/i)
  assert.ok(checkin.text.includes(JSON.stringify({ ownerID: first, sessionID: worker.id, forms: 0, permissions: 1 })))

  await api(`${permissionPath}/${permission.id}/reply`, { decision: 'reject', message: 'Do not read the fixture file.' }, other)
  await wait(worker.id)
  assert.equal((await answerRpc()).ok, false)
  assert.deepEqual(await receipts(), [receipt])
  assert.deepEqual(await read(permissionPath), [])
  assert.deepEqual((await state()).count, { own: 0, children: 0, total: 0, complete: true })
  const outcome = (await read(`${sessionPath}/message`)).flatMap((message) => message.content ?? [])
    .filter((part) => part.id === `call_${marker}`)
  assert.equal(outcome.length, 1)
  assert.match(JSON.stringify(outcome[0].state), /denied|rejected|Do not read the fixture file/i)
  assert.ok(!JSON.stringify(outcome[0].state).includes(protectedText))
  console.log('Verified nested native permission routing and denial after a positive Crew choice, with no duplicate request or receipt')
  return worker
}
