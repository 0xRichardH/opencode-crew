import assert from 'node:assert/strict'

export async function decisionChecks({ api, call, wait, a, b, first, second, decoy }) {
  const id = 'fixture-output-format'
  const question = 'Which format should the fixture export use?'
  const choices = ['CSV', 'JSON']
  const ask = (sessionID) => ({ action: 'ask', sessionID, id, question, choices })
  const review = (ownerID) => ({ ownerID, id, revision: 1 })
  const report = (sessionID, marker, input) =>
    call(sessionID, marker, 'execute', {
      code: `return await tools.crew_report(${JSON.stringify(input)})`,
    })
  const decisions = async (sessionID) => (await api('rpc/crew/board', { input: { sessionID } })).decisions
  const rpc = (input) => api('rpc/crew/decision', { input })
  const rejected = async (input) => assert.equal((await rpc(input)).ok, false)
  const switchAgent = (sessionID, agent) => api(`session/${sessionID}/agent`, { agent })
  const receipts = async (sessionID) =>
    (await api(`session/${sessionID}/message`)).filter(
      (message) => message.type === 'user' && message.text.includes(id),
    )
  const checkReceipt = async (sessionID, ...details) => {
    await wait(sessionID)
    const messages = await receipts(sessionID)
    assert.equal(messages.length, 1, `decision receipt count in ${sessionID}`)
    const origin = new Map([
      [a, first],
      [first, a],
      [b, second],
      [second, b],
    ])
    assert.equal(messages[0].metadata?.sessionOrigin?.sessionID, origin.get(sessionID))
    for (const detail of details) assert.match(messages[0].text, detail)
  }
  const checkDecision = async (sessionID, ownerID, expected) => {
    const rows = await decisions(sessionID)
    assert.equal(rows.length, 1, `decision count in ${sessionID}`)
    const row = rows[0]
    for (const [key, value] of Object.entries({ sessionID, ownerID, id, question, choices, ...expected }))
      assert.deepEqual(row[key], value, `decision ${key} in ${sessionID}`)
  }

  await report(decoy, 'decision-unlinked', ask(a))
  await switchAgent(first, 'reference')
  await report(first, 'decision-wrong-role', ask(a))
  assert.deepEqual(await decisions(a), [])
  await switchAgent(first, 'crew-coordinator')
  await report(first, 'decision-first-ask', ask(a))
  await report(first, 'decision-repeat-ask', ask(a))
  await report(second, 'decision-second-ask', ask(b))
  for (const [sessionID, ownerID] of [
    [a, first],
    [b, second],
  ]) {
    await checkReceipt(
      sessionID,
      new RegExp(ownerID),
      /Which format should the fixture export use\?/,
      /CSV/,
      /JSON/,
    )
    await checkDecision(sessionID, ownerID, { stage: 'review', revision: 1, delivery: 'delivered' })
  }
  assert.deepEqual(await decisions(decoy), [])
  assert.deepEqual(await receipts(decoy), [])

  const leadBasis = 'The agreed fixture format is CSV.'
  await report(b, 'decision-wrong-lead', { ...review(first), action: 'resolve', choice: 1, basis: leadBasis })
  await checkDecision(a, first, { stage: 'review', revision: 1 })
  assert.deepEqual(await receipts(first), [])
  await report(a, 'decision-lead-resolve', {
    ...review(first),
    action: 'resolve',
    choice: 0,
    basis: leadBasis,
  })
  await checkReceipt(first, /CSV/, /lead/i)
  const leadAnswer = {
    stage: 'answered',
    revision: 2,
    choice: 0,
    actor: 'lead',
    basis: leadBasis,
    delivery: 'delivered',
  }
  await checkDecision(a, first, leadAnswer)
  assert.deepEqual(await receipts(second), [])

  const escalationBasis = 'The required output format is undecided.'
  await report(b, 'decision-escalate', { ...review(second), action: 'escalate', basis: escalationBasis })
  await checkDecision(b, second, { stage: 'inbox', revision: 2, basis: escalationBasis, delivery: null })
  const answer = { sessionID: b, ownerID: second, id, revision: 2, action: 'answer', choice: 1 }
  await rejected({ ...answer, ownerID: first })
  await rejected({ ...answer, revision: 1 })
  await rejected({ ...answer, choice: 2 })
  await checkDecision(b, second, { stage: 'inbox', revision: 2, choice: null, actor: null })
  assert.deepEqual(await receipts(second), [])

  await switchAgent(second, 'reference')
  const responses = await Promise.all([rpc(answer), rpc(answer)])
  assert.equal(responses.filter((response) => response.ok).length, 1)
  const saved = { stage: 'answered', revision: 3, choice: 1, actor: 'user', delivery: 'failed' }
  await checkDecision(b, second, saved)
  await rejected({ ...answer, choice: 0 })
  assert.deepEqual(await receipts(second), [])
  console.log(
    'Verified decision isolation, ownership, duplicate report, stale answer, lead resolution, escalation and saved delivery failure',
  )

  return async () => {
    await checkDecision(a, first, leadAnswer)
    await checkDecision(b, second, saved)
    await switchAgent(second, 'crew-coordinator')
    assert.deepEqual(await receipts(second), [])
    const retry = { sessionID: b, ownerID: second, id, revision: 3, action: 'retry' }
    assert.equal((await rpc(retry)).ok, true)
    await checkReceipt(second, /JSON/, /user/i)
    await rejected(answer)
    await rejected(retry)
    await checkDecision(b, second, { ...saved, delivery: 'delivered' })
    await checkReceipt(first, /CSV/, /lead/i)
    await checkReceipt(second, /JSON/, /user/i)
    await checkReceipt(a)
    await checkReceipt(b)
    console.log('Verified restart and explicit retry deliver the saved answer once to its owner')
  }
}
