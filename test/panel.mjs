import assert from 'node:assert/strict'
import { openCrewPanel } from '../gui/panel.ts'
import { countPending, rowStatus, sortRoots, totalPending } from '../gui/row.ts'
import { isPstackPackage } from '../models.ts'
import { board, catalog, dispatchKey, dispatchPrefix, readChoices } from '../wasm.ts'

function makeRow(overrides = {}) {
  return {
    id: 'ses_default',
    title: 'Task',
    directory: '/repo',
    agent: 'crew-coordinator',
    outcome: null,
    forms: 0,
    permissions: 0,
    updated: 100,
    children: [],
    ...overrides,
  }
}

export function panelChecks() {
  const opened = []
  const dismissed = new Set()
  const open = (session, state = 'closed') =>
    openCrewPanel(
      session,
      (id) => dismissed.has(id),
      state,
      (id) => opened.push(id),
    )

  open({ id: 'lead', agent: 'crew-lead' })
  assert.deepEqual(opened, ['lead'])

  opened.length = 0
  dismissed.add('lead')
  open({ id: 'lead', agent: 'crew-lead' })
  assert.deepEqual(opened, [])

  open({ id: 'other-lead', agent: 'crew-lead' })
  assert.deepEqual(opened, ['other-lead'])

  opened.length = 0
  for (const agent of ['op-x', 'crew-coordinator', 'build', undefined])
    open({ id: `session-${agent}`, agent })
  assert.deepEqual(opened, [])

  for (const state of ['listed', 'selected', 'visible'])
    open({ id: 'open', agent: 'crew-lead' }, state)
  open(undefined)
  assert.deepEqual(opened, [])

  const children = Array.from({ length: 256 }, (_, i) =>
    makeRow({ id: `ses_worker_${i}`, title: `Worker ${i} ${'x'.repeat(128)}`, permissions: null }),
  )
  const root = makeRow({ permissions: null, children })
  const rawRow = ({ permissions, ...row }) => ({ ...row, available: true, active: false })
  const raw = { ...rawRow(root), children: children.map(rawRow) }
  assert.ok(Buffer.byteLength(JSON.stringify(root)) > 64 * 1024)
  for (let i = 0; i < 10; i++) assert.deepEqual(board([raw]).roots, [root])

  const inactive = Array.from({ length: 10 }, (_, i) => ({
    ...rawRow(makeRow({ id: `ses_old_${i}`, updated: i })),
    permissions: 0,
  }))
  const expectedRecent = inactive.slice(2).reverse().map((row) => row.id)
  inactive[0].children = [rawRow(makeRow({ id: 'ses_recent_child', updated: 1000 }))]
  const capped = board(inactive, false)
  assert.deepEqual(capped.roots.map((row) => row.id), expectedRecent)
  assert.equal(capped.olderCount, 2)
  const expanded = board(inactive, true)
  assert.equal(expanded.roots.length, 10)
  assert.equal(expanded.olderCount, 0)
  for (const state of [{ active: true }, { forms: 1 }, { permissions: 1 }]) {
    const worker = { ...rawRow(makeRow({ id: 'ses_worker', updated: 0 })), ...state }
    const visible = board([{ ...inactive[0], children: [worker] }, ...inactive.slice(1)])
    assert.deepEqual(visible.roots.map((row) => row.id), ['ses_old_0', ...expectedRecent])
    assert.equal(visible.olderCount, 1)
  }

  const blockedChild = makeRow({ id: 'ses_worker', forms: 1, permissions: 1, updated: 50 })
  const parent = makeRow({
    id: 'ses_parent',
    outcome: 'succeeded',
    updated: 10,
    children: [blockedChild],
  })
  assert.deepEqual(countPending(parent), { own: 0, children: 2, total: 2 })
  assert.equal(totalPending([parent]), 2)
  assert.equal(rowStatus(parent, { ses_parent: {} }, true).text, 'Waiting')
  assert.equal(rowStatus(parent, { ses_parent: {} }, false).text, 'Running')
  assert.equal(rowStatus(parent, {}, true).text, 'Waiting')
  assert.equal(rowStatus(parent, {}, false).text, 'Run succeeded')
  assert.equal(rowStatus(makeRow({ forms: 1 }), {}, false).text, 'Waiting')
  assert.equal(rowStatus(makeRow({ permissions: 1 }), null, false).text, 'Waiting')
  assert.equal(rowStatus(makeRow({ directory: '' }), {}, false).text, 'Unknown')

  const pendingPerm = makeRow({ id: 'ses_perm', permissions: 1, updated: 1 })
  const activeRow = makeRow({ id: 'ses_active', updated: 5 })
  const newerIdle = makeRow({ id: 'ses_newer', outcome: 'succeeded', updated: 500 })
  const olderIdle = makeRow({ id: 'ses_older', outcome: 'succeeded', updated: 200 })
  const unavailable = makeRow({ id: 'ses_gone', directory: '', forms: null, permissions: null, updated: 0, children: null })
  const sorted = sortRoots([unavailable, olderIdle, newerIdle, activeRow, pendingPerm], { ses_active: {} })
  assert.deepEqual(
    sorted.map((row) => row.id),
    ['ses_perm', 'ses_active', 'ses_newer', 'ses_older', 'ses_gone'],
  )

  assert.deepEqual(readChoices({ lead: '', coordinator: 'bad' }), {
    lead: 'google/gemini-4-neon',
    coordinator: 'Routing rule',
  })
  assert.deepEqual(readChoices({ lead: 'fixture/local#', coordinator: 'fixture/other#high' }), {
    lead: 'google/gemini-4-neon',
    coordinator: 'fixture/other#high',
  })
  assert.deepEqual(
    catalog([
      { providerID: 'fixture', id: 'ok', enabled: true, type: 'chat', variants: [{ id: 'high' }] },
      { providerID: 'fixture', id: 'no-variants', enabled: true, type: 'chat' },
      { broken: true },
    ]),
    [
      { model: 'fixture/ok', variants: ['high'] },
      { model: 'fixture/no-variants', variants: [] },
    ],
  )
  assert.equal(dispatchKey('ses_lead', ''), '')
  assert.equal(dispatchKey('', 'ses_owner'), '')
  assert.equal(dispatchKey('bad', 'ses_owner'), '')
  assert.equal(dispatchPrefix('bad'), '')

  assert.ok(isPstackPackage('opencode-pstack'))
  assert.ok(isPstackPackage('opencode-pstack@0.15.51'))
  assert.ok(isPstackPackage('github:0xRichardH/opencode-pstack'))
  assert.ok(isPstackPackage('github:0xRichardH/opencode-pstack#main'))
  assert.ok(isPstackPackage('git+https://github.com/0xRichardH/opencode-pstack.git#e361e9a'))
  assert.ok(isPstackPackage('https://github.com/0xRichardH/opencode-pstack'))
  assert.ok(!isPstackPackage('github:other/opencode-pstack'))

  console.log('Verified crew panel rules, pending rollup, root sorting, WASM hardening, and pstack specs')
}
