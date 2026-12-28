import assert from 'node:assert/strict'

export async function decisionChecks({ api, call, wait, a, b, first, second, decoy, other }) {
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

    const leadAsk = {
      action: 'ask',
      ownerID: second,
      id: 'fixture-lead-output',
      question: 'Which format should the release notes use?',
      choices: ['Markdown', 'Plain text'],
    }
    const leadReport = async (sessionID, marker, input) => JSON.parse(await report(sessionID, marker, input))
    const reportRejected = async (sessionID, marker, input) => {
      const result = await leadReport(sessionID, marker, input)
      assert.equal(result.ok, false, marker)
      assert.equal(typeof result.error, 'string', marker)
    }
    const leadRow = async (id = leadAsk.id) => (await decisions(b)).find((row) => row.id === id)
    const history = (sessionID) => api(`session/${sessionID}/message`)
    const leadReceipts = async (id) =>
      (await history(second)).filter((message) => message.type === 'user' && message.text.includes(id))

    const opened = await leadReport(b, 'lead-direct-inbox', leadAsk)
    assert.equal(opened.ok, true, JSON.stringify(opened))
    assert.equal(opened.stage, 'inbox')
    assert.equal(opened.revision, 2)
    assert.equal(opened.delivery, null)
    const inbox = await leadRow()
    assert.equal(inbox.stage, 'inbox')
    assert.equal(inbox.revision, 2)
    assert.equal(inbox.delivery, null)
    assert.equal(inbox.origin, 'lead')
    assert.equal(inbox.basis, 'Lead requested your choice.')
    assert.equal(inbox.actor, null)
    assert.equal(inbox.choice, null)
    assert.deepEqual(inbox.choices, leadAsk.choices)
    assert.equal(inbox.question, leadAsk.question)
    const repeated = await leadReport(b, 'repeat-lead-inbox', leadAsk)
    assert.equal(repeated.ok, true)
    assert.equal(repeated.revision, 2)
    await reportRejected(a, 'wrong-lead-inbox', { ...leadAsk, id: 'fixture-unowned-lead' })
    await reportRejected(second, 'coordinator-acting-as-lead', { ...leadAsk, id: 'fixture-wrong-role-lead' })
    await reportRejected(b, 'lead-id-conflicts-with-coordinator', { ...leadAsk, id, question, choices })
    await reportRejected(second, 'coordinator-id-conflicts-with-lead', {
      ...ask(b),
      id: leadAsk.id,
      question: leadAsk.question,
      choices: leadAsk.choices,
    })
    assert.deepEqual((await decisions(b)).map((row) => row.id).sort(), [leadAsk.id, id])
    assert.equal((await decisions(a)).length, 1)

    await api(`session/${b}/prompt`, { text: 'Markdown' })
    await wait(b)
    assert.deepEqual(await leadRow(), inbox)
    assert.deepEqual(await leadReceipts(leadAsk.id), [])
    assert.ok(
      !(await history(b)).some(
        (message) => message.type === 'user' && message.metadata?.sessionOrigin && message.text.includes(leadAsk.id),
      ),
    )

    const chatAnswer = { action: 'answer', ownerID: second, id: leadAsk.id, revision: 2, choice: 0 }
    await reportRejected(b, 'lead-cannot-resolve-user-inbox', {
      ...chatAnswer,
      action: 'resolve',
      basis: 'The lead prefers Markdown.',
    })
    await reportRejected(b, 'Please use Markdown!', { ...chatAnswer, revision: 1 })
    await reportRejected(b, 'I choose Markdown!', { ...chatAnswer, choice: 1 })
    await reportRejected(b, 'Could we use Markdown?', chatAnswer)
    const forwarded = await call(b, 'I choose Markdown.', 'execute', {
      code: `return await tools.crew_report(${JSON.stringify(chatAnswer)})`,
    }, { sessionOrigin: { sessionID: second } })
    assert.equal(JSON.parse(forwarded).ok, false)
    const otherAsk = { ...leadAsk, id: 'fixture-lead-format-overlap', choices: ['Markdown', 'HTML'] }
    const premature = { ...chatAnswer, id: otherAsk.id, choice: 1 }
    const turn = JSON.parse(await call(b, 'HTML!', 'execute', {
      code: `const opened = await tools.crew_report(${JSON.stringify(otherAsk)})
const answered = await tools.crew_report(${JSON.stringify(premature)})
return { opened: JSON.parse(opened), answered: JSON.parse(answered) }`,
    }))
    assert.equal(turn.opened.ok, true)
    assert.equal(turn.answered.ok, false, 'Chat predating the Inbox cannot answer it')
    assert.equal(typeof turn.answered.error, 'string')
    const otherInbox = await leadRow(otherAsk.id)
    assert.equal(otherInbox.stage, 'inbox')
    await reportRejected(b, 'Markdown please.', chatAnswer)
    assert.deepEqual(await leadRow(), inbox)
    assert.deepEqual(await leadRow(otherAsk.id), otherInbox)
    assert.deepEqual(await leadReceipts(leadAsk.id), [])
    assert.deepEqual(await leadReceipts(otherAsk.id), [])

    const panelAnswer = { ...chatAnswer, sessionID: b, id: otherAsk.id, choice: 1 }
    assert.equal((await api('rpc/crew/decision', { input: panelAnswer }, other)).ok, false)
    const competing = await Promise.all([
      rpc(panelAnswer),
      api('rpc/crew/decision', { input: { ...panelAnswer, choice: 0 } }, other),
    ])
    assert.equal(competing.filter((r) => r.ok).length, 1)
    await rejected(panelAnswer)
    const panelRow = await leadRow(otherAsk.id)
    assert.equal(panelRow.stage, 'answered')
    assert.equal(panelRow.revision, 3)
    assert.equal(panelRow.actor, 'user')
    assert.equal(panelRow.choice, 1)
    assert.equal(panelRow.chatMessageID, undefined)
    await wait(second)
    const panelReceipts = await leadReceipts(otherAsk.id)
    assert.equal(panelReceipts.length, 1)
    assert.match(panelReceipts[0].text, /HTML/)

    const text = 'Please use Markdown.'
    const answered = await leadReport(b, text, chatAnswer)
    assert.equal(answered.ok, true, JSON.stringify(answered))
    assert.equal(answered.stage, 'answered')
    assert.equal(answered.revision, 3)
    assert.equal(answered.delivery, 'delivered')
    const source = (await history(b)).find((message) => message.type === 'user' && message.text === text)
    assert.ok(source?.id)
    assert.deepEqual(await leadRow(), {
      ...inbox,
      stage: 'answered',
      revision: 3,
      actor: 'user',
      choice: 0,
      delivery: 'delivered',
      chatMessageID: source.id,
    })
    await rejected({ ...chatAnswer, sessionID: b })
    await wait(second)
    const chatReceipts = await leadReceipts(leadAsk.id)
    assert.equal(chatReceipts.length, 1)
    assert.equal(chatReceipts[0].metadata?.sessionOrigin?.sessionID, b)
    assert.match(chatReceipts[0].text, /Markdown/)
    assert.ok(chatReceipts[0].text.includes(source.id))
    console.log('Verified direct lead Inbox, role and origin checks, explicit chat and panel answers, and source receipt')
  }
}

export async function markDecisionChecks({ api, call, wait, sessionID, ownerID, wrongSessionID, other }) {
  const id = 'fixture-marked-decision'
  const ask = {
    action: 'ask', ownerID, id,
    question: 'Which layout should the report use?', choices: ['Compact', 'Detailed'],
  }
  const report = (marker, input) => call(sessionID, marker, 'execute', {
    code: `return await tools.crew_report(${JSON.stringify(input)})`,
  })
  const board = async () => (await api('rpc/crew/board', { input: { sessionID } })).decisions
  const mark = { sessionID, ownerID, id, revision: 2, action: 'mark' }
  const rpc = (input, directory) => api('rpc/crew/decision', { input }, directory)
  const rejected = async (input, directory) => {
    const result = await rpc(input, directory).catch((error) => {
      assert.match(error.message, /^rpc[/]crew[/]decision: 400 .*rpc\.invalid_input/)
      return { ok: false }
    })
    assert.equal(result.ok, false, JSON.stringify(input))
  }
  const userMessages = async (session) => {
    await wait(session)
    return (await api(`session/${session}/message`)).filter((message) => message.type === 'user')
  }

  assert.equal(JSON.parse(await report('open-to-mark', ask)).ok, true)
  const [pending] = await board()
  assert.equal(pending.stage, 'inbox')
  assert.equal(pending.revision, 2)
  assert.match(await report('attempt-tool-mark', mark), /Invalid arguments for tool "crew_report":\s*- action:/)
  await rejected({ ...mark, sessionID: wrongSessionID })
  await rejected(mark, other)
  await rejected({ ...mark, revision: 1 })
  await rejected({ ...mark, choice: 0 })
  assert.deepEqual(await board(), [pending])

  const before = await Promise.all([userMessages(sessionID), userMessages(ownerID)])
  assert.equal((await rpc(mark)).ok, true)
  const handled = {
    ...pending, stage: 'handled', revision: 3, actor: 'user', choice: null, delivery: null,
  }
  const markedBoard = await board()
  assert.deepEqual(markedBoard, [handled])
  assert.equal(Object.hasOwn(markedBoard[0], 'chatMessageID'), false)
  await rejected(mark)
  await rejected({ ...mark, revision: 3 })
  await rejected({ ...mark, revision: 3, action: 'retry' })
  await rejected({ ...mark, revision: 3, action: 'answer', choice: 0 })
  assert.deepEqual(await Promise.all([userMessages(sessionID), userMessages(ownerID)]), before)

  const repeated = JSON.parse(await report('repeat-marked-question', ask))
  assert.equal(repeated.ok, true)
  assert.equal(repeated.stage, 'handled')
  assert.equal(repeated.revision, 3)
  const renewedID = `${id}-renewed`
  assert.equal(JSON.parse(await report('renew-marked-question', { ...ask, id: renewedID })).ok, true)
  const renewed = { ...pending, id: renewedID }
  assert.deepEqual(await board(), [handled, renewed])
  console.log('Verified Mark, rejected transitions, unchanged chat and renewal under a new ID')

  return async (records) => {
    const record = records[`messages/${sessionID}/${ownerID}/${id}`]
    assert.equal(record.prompt, null)
    assert.deepEqual(record.decision, handled)
    assert.deepEqual(await board(), [handled, renewed])
    const renewedMark = { ...mark, id: renewedID }
    const [marked, answered] = await Promise.all([
      rpc(renewedMark), rpc({ ...renewedMark, action: 'answer', choice: 1 }),
    ])
    assert.equal([marked, answered].filter((result) => result.ok).length, 1)
    assert.deepEqual(await board(), [handled, {
      ...renewed,
      stage: marked.ok ? 'handled' : 'answered',
      revision: 3,
      actor: 'user',
      choice: marked.ok ? null : 1,
      delivery: marked.ok ? null : 'delivered',
    }])
    const receipts = (await userMessages(ownerID)).filter((message) => message.text.includes(renewedID))
    assert.equal(receipts.length, marked.ok ? 0 : 1)
    console.log('Verified Mark persists through restart, adoption and check-in, and races safely with Answer')
  }
}
