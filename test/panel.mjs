import assert from 'node:assert/strict'
import { openCrewPanel } from '../gui/panel.ts'
import { assignmentView, countPending, group, rowAction, rowStatus, sortRoots, totalPending } from '../gui/row.ts'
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
  assert.deepEqual(countPending(parent), { own: 0, children: 2, total: 2, complete: true })
  assert.deepEqual(totalPending([parent]), { total: 2, complete: true })
  assert.equal(rowStatus(parent, { ses_parent: {} }, true).text, 'Waiting')
  assert.equal(rowStatus(parent, { ses_parent: {} }, false).text, 'Running')
  assert.equal(rowStatus(parent, {}, true).text, 'Waiting')
  assert.equal(rowStatus(parent, {}, false).text, 'Run succeeded')
  assert.equal(rowStatus(makeRow({ forms: 1 }), {}, false).text, 'Waiting')
  assert.equal(rowStatus(makeRow({ permissions: 1 }), null, false).text, 'Waiting')
  assert.equal(rowStatus(makeRow({ directory: '' }), {}, false).text, 'Unknown')

  const worker = makeRow({ id: 'ses_worker' })
  const grandchild = makeRow({ id: 'ses_grandchild' })
  const folded = { ...parent, children: [{ ...worker, children: [grandchild] }] }
  assert.equal(rowStatus(folded, { ses_grandchild: {} }, true).text, 'Running')
  assert.equal(rowStatus(folded, null, true).text, 'Unknown')
  for (const fault of [{ forms: null }, { permissions: null }, { children: null }, { childrenIncomplete: true }]) {
    const incomplete = { ...parent, children: [blockedChild, { ...grandchild, ...fault }] }
    assert.deepEqual(totalPending([incomplete]), { total: 2, complete: false })
    assert.equal(rowStatus(incomplete, {}, true).text, 'Waiting')
  }
  const partialTree = { ...folded, childrenIncomplete: true }
  assert.equal(rowStatus(partialTree, { ses_grandchild: {} }, true).text, 'Running')
  assert.equal(rowStatus(partialTree, {}, true).text, 'Unknown')
  assert.deepEqual(totalPending([partialTree]), { total: 0, complete: false })
  assert.deepEqual(totalPending([folded]), { total: 0, complete: true })

  const project = { revision: 2 }
  const review = { briefRevision: 2, reviewState: 'review', summary: 'Ready to check', blocker: null }
  const verified = { ...review, reviewState: 'verified' }
  const classify = (row, active, handoff) =>
    group(row, active, project, handoff ? { [row.id]: handoff } : {})
  assert.equal(classify(parent, null, verified), 'Needs you')
  assert.equal(classify(partialTree, { ses_grandchild: {} }, verified), 'Working')
  assert.equal(classify(partialTree, {}, verified), 'Unknown')
  assert.equal(classify(folded, null, review), 'Unknown')
  assert.equal(classify(folded, {}, { ...review, briefRevision: 1 }), 'Unknown')
  assert.equal(classify(folded, {}, undefined), 'Unknown')
  assert.equal(classify(folded, {}, { ...review, blocker: 'human', reviewState: 'working' }), 'Needs you')
  assert.equal(classify(folded, null, { ...review, blocker: 'external', reviewState: 'working', nextAction: 'Check build' }), 'Working')
  assert.equal(classify(folded, {}, review), 'Ready for review')
  assert.equal(classify(folded, {}, verified), 'Done')
  assert.equal(classify(folded, {}, { ...review, blocker: 'human', reviewState: 'cancelled' }), 'Done')

  const report = { ...review, updatedAt: 42, steeringID: 'msg_review', gaps: [], evidence: [] }
  const click = (row, section, handoff, seen = 0) => rowAction(row, section, handoff, seen)
  assert.deepEqual(click(parent, 'Needs you', report), { sessionID: blockedChild.id })
  assert.deepEqual(click({ ...parent, permissions: 1 }, 'Needs you', report), { sessionID: parent.id })
  const nestedRequest = { ...folded, children: [{ ...worker, children: [{ ...grandchild, forms: 1 }] }] }
  assert.deepEqual(click(nestedRequest, 'Needs you', report), { sessionID: grandchild.id })
  assert.deepEqual(click(folded, 'Ready for review', report, 41), { unread: true, action: 'close' })
  assert.deepEqual(click(folded, 'Ready for review', report, 42), { unread: false, action: 'close' })
  assert.deepEqual(click(folded, 'Working', report), { unread: false, action: undefined })
  assert.deepEqual(click(folded, 'Unknown', report), { sessionID: folded.id })
  assert.deepEqual(click(worker, 'Ready for review', undefined), { sessionID: worker.id })
  for (const reviewState of ['closed', 'verified', 'cancelled']) {
    assert.deepEqual(click(folded, 'Done', { ...report, reviewState }), {
      unread: false, action: reviewState === 'cancelled' ? undefined : 'reopen',
    })
  }

  const history = inactive.map((row) => makeRow({ id: row.id, updated: row.updated }))
  const oldReview = makeRow({ id: 'ses_old_review', updated: -1 })
  const oldRequest = makeRow({ id: 'ses_old_request', updated: -1, permissions: 1 })
  const roots = sortRoots([...history, oldReview, oldRequest], {})
  const list = (includeOlder) => assignmentView(roots, {}, project, { [oldReview.id]: review }, includeOlder)
  const recent = list(false)
  assert.deepEqual(recent.sections.map(({ name, count }) => [name, count]), [
    ['Needs you', 1], ['Ready for review', 1], ['Unknown', 10],
  ])
  assert.deepEqual(recent.sections.map(({ collapsed }) => collapsed), [false, false, true])
  const partial = { ...partialTree, id: 'ses_partial' }
  const mixed = assignmentView([oldReview, folded, partial], { [folded.id]: {} }, project, { [oldReview.id]: review }, false)
  assert.deepEqual(mixed.sections.map(({ name, collapsed }) => [name, collapsed]), [
    ['Ready for review', false], ['Working', false], ['Unknown', false],
  ])
  assert.equal(assignmentView([oldReview], null, project, {}, false).sections[0].collapsed, false)
  assert.equal(recent.olderCount, 2)
  assert.deepEqual(recent.sections.flatMap(({ rows }) => rows.map(({ id }) => id)), [oldRequest.id, oldReview.id, ...expectedRecent])
  assert.equal(list(true).sections.flatMap(({ rows }) => rows).length, roots.length)

  const completed = { [oldReview.id]: { ...report, reviewState: 'closed', updatedAt: 1000 } }
  const afterClose = assignmentView(sortRoots(roots, {}, completed), {}, project, completed, false)
  const done = afterClose.sections.find(({ name }) => name === 'Done')
  assert.equal(done.collapsed, true)
  assert.deepEqual(done.rows, [oldReview])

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
