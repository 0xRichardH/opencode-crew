import assert from 'node:assert/strict'
import { openCrewPanel } from '../gui/panel.ts'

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
  console.log('Verified crew panel auto-open and per-session dismissal rules')
}
