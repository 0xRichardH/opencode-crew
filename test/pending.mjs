import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'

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
