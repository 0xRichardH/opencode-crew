import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

export async function olderChecks({ api, create, dispatch, home, other, pending, wait, eventually }) {
  const sessionID = await create('Older assignments')
  const older = await dispatch(sessionID, 'cap-older', other, 'Older assignment')
  const worker = await api('session', { parentID: older, title: 'Older worker' }, other)
  const descendant = await api('session', { parentID: worker.id, title: 'Older descendant' }, other)
  assert.equal(descendant.location.directory, other)
  assert.notEqual(descendant.projectID, (await api(`session/${sessionID}`)).projectID)
  const hidden = await dispatch(sessionID, 'cap-hidden', home, 'Another older assignment')
  const recent = []
  for (let i = 0; i < 8; i++) {
    recent.unshift(await dispatch(sessionID, `cap-recent-${i}`, home, `Recent assignment ${i}`))
  }

  const board = (includeOlder) => api('rpc/crew/board', { input: { sessionID, includeOlder } })
  const ids = (roots) => roots.map((row) => row.id)
  const checkVisible = async (expected, olderCount, includeOlder) => {
    const result = await board(includeOlder)
    assert.deepEqual(ids(result.roots).sort(), [...expected].sort())
    assert.equal(result.olderCount, olderCount)
    return result.roots
  }

  assert.deepEqual(ids(await checkVisible(recent, 2)), recent)
  await checkVisible(recent, 2, false)
  await checkVisible([...recent, hidden, older], 0, true)

  const formPath = `session/${descendant.id}/form`
  const form = await api(formPath, {
    title: 'Review older assignment',
    fields: [{ key: 'answer', type: 'string', required: true }],
  }, other)
  assert.equal(form.sessionID, descendant.id)
  assert.equal((await api('session/active', undefined, other))[descendant.id], undefined)
  const withForm = await checkVisible([...recent, older], 1)
  assert.equal(withForm.find((row) => row.id === older).children[0].children[0].forms, 1)
  await api(`${formPath}/${form.id}/reply`, { answer: { answer: 'Done' } }, other)
  await checkVisible(recent, 2)

  const permissionPath = `session/${descendant.id}/permission`
  const request = await api(permissionPath, { action: 'read', resources: [`${other}/pending.env`] }, other)
  assert.equal(request.effect, 'ask')
  assert.equal((await api('session/active', undefined, other))[descendant.id], undefined)
  await checkVisible([...recent, older], 1)
  const cold = join(home, 'new-location')
  mkdirSync(cold)
  await eventually(async () => (await api('plugin', undefined, cold)).some((p) => p.id === 'crew' && p.state.status === 'active'))
  const initial = await api('rpc/crew/board', { input: { sessionID } }, cold)
  assert.equal(initial.roots[0].id, older, 'Existing worker permission in a different location')
  await api(`${permissionPath}/${request.id}/reply`, { decision: 'reject' }, other)
  assert.deepEqual(await api(permissionPath, undefined, other), [])
  await checkVisible(recent, 2)

  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const marker = 'cap-active-worker'
  pending.set(marker, () => {
    started.resolve()
    return release.promise
  })
  try {
    await api(`session/${descendant.id}/prompt`, { text: marker }, other)
    await Promise.race([started.promise, wait(descendant.id).then(() => assert.fail('Worker never reached the model'))])
    await Promise.all(recent.map((id, i) => api(`session/${id}`, { title: `Updated assignment ${i}` }, home, 'PATCH')))
    const active = await api('session/active', undefined, other)
    assert.equal(active[older], undefined)
    assert.equal(active[worker.id], undefined)
    assert.equal(active[descendant.id]?.type, 'running')
    const rows = await checkVisible([...recent, older], 1)
    const root = rows.find((row) => row.id === older)
    const child = root.children[0]
    const grandchild = child.children[0]
    assert.equal(grandchild.id, descendant.id)
    const latest = Math.max(root.updated, child.updated, grandchild.updated)
    assert.ok(rows.filter((row) => row.id !== older).every((row) => row.updated > latest))
  } finally {
    release.resolve()
  }
  await wait(descendant.id)
}
