import assert from 'node:assert/strict'
import { group, loadPermissions } from '../gui/row.ts'

const board = (api, sessionID) => api('rpc/crew/board', { input: { sessionID, includeOlder: true } })

async function projects(api, directory, archived = false) {
  const items = []
  const cursors = new Set()
  let after
  do {
    const page = await api('rpc/crew/projects', { input: { directory, archived, after } }, directory)
    items.push(...page.items)
    after = page.next
    assert.ok(!cursors.has(after), `Projects cursor repeated in ${directory}`)
    cursors.add(after)
  } while (after)
  assert.equal(new Set(items.map((item) => item.sessionID)).size, items.length)
  return items
}

async function edit(api, sessionID, changes, { revision = 0, updatedAt = 0 } = {}, directory) {
  return api('rpc/crew/project', { input: { sessionID, revision, updatedAt, ...changes } }, directory)
}

export async function emptyProjectChecks({ api, home, emptyLead, modelRequests }) {
  const before = modelRequests()
  const result = await board(api, emptyLead)
  assert.equal(result.project, null)
  assert.deepEqual(result.handoffs, {})
  assert.deepEqual(await projects(api, home), [])
  assert.deepEqual(await projects(api, home, true), [])
  assert.equal(modelRequests(), before, 'Opening an empty Crew board or listing projects started a model turn')
}

export async function projectChecks({ api, call, create, dispatch, wait, home, other, modelRequests }) {
  const baseline = await projects(api, home)
  const known = new Set(baseline.map((item) => item.sessionID))
  const added = async (archived) => (await projects(api, home, archived)).filter((item) => !known.has(item.sessionID))
  const title = 'Review the release notes'
  const a = await create('Studio planning')
  const b = await create('Other planning')
  const legacy = await create('Legacy workspace brief', 'op-x')
  const instructionsLead = await create('Instructions only', 'op-x')
  const pinsLead = await create('Pins only', 'op-x')
  const ordinary = await create('Ordinary fixtures', 'reference')
  const decoy = await create(title, 'crew-coordinator')
  const notProject = [a, b, legacy, instructionsLead, pinsLead, ordinary, decoy]
  await api(`session/${legacy}`, { title: 'Renamed legacy workspace' }, home, 'PATCH')
  const before = modelRequests()
  for (const sessionID of notProject) assert.equal((await board(api, sessionID)).project, null)
  assert.deepEqual(await added(), [])
  assert.equal(modelRequests(), before, 'Reading open and renamed sessions started a model turn')
  assert.equal((await edit(api, ordinary, { goal: 'Not a project' })).ok, false)
  await api(`session/${legacy}/prompt`, { text: 'Create history for the fork fixture.' })
  await wait(legacy)
  const fork = await api(`session/${legacy}/fork`, {})
  assert.ok(fork.fork)
  assert.equal((await edit(api, fork.id, { goal: 'Not a project' })).ok, false)
  await dispatch(fork.id, 'fork-project-dispatch', home, 'Assignment from a fork', 'op-orchestrator')
  assert.equal((await board(api, fork.id)).project, null)
  assert.deepEqual(await added(), [])

  const initialScope = 'Inspect the first release-note draft.'
  const initialCreate = { agent: 'crew-coordinator', directory: other, title }
  const firstResult = await call(a, 'project-initial-dispatch', 'execute', {
    code: `
      const result = await tools.crew_project({action: 'read'})
      const read = typeof result === 'string' ? JSON.parse(result) : result
      if (!read.ok || read.project !== null) throw new Error('Expected an empty project')
      return await tools.opencode.session.create({
        ...${JSON.stringify(initialCreate)},
        prompt: JSON.stringify({ sessionID: ${JSON.stringify(a)}, steeringID: read.steeringID, briefRevision: 0,
          scope: ${JSON.stringify(initialScope)}, criteria: ['Identify broken links.'] }),
      })
    `,
  })
  const first = JSON.parse(firstResult).sessionID
  await wait(first)
  const firstBoard = await board(api, a)
  const firstProject = firstBoard.project
  assert.equal(firstProject.revision, 0)
  assert.equal(firstProject.title, 'Studio planning')
  const leadMessage = (await api(`session/${a}/message`)).find((message) =>
    message.content?.some((part) => part.id === 'call_project-initial-dispatch'),
  )
  const initialMessage = (await api(`session/${first}/message`, undefined, other)).find((message) => message.type === 'user')
  assert.deepEqual(JSON.parse(initialMessage.text), {
    sessionID: a, steeringID: leadMessage.id, briefRevision: 0, scope: initialScope, criteria: ['Identify broken links.'],
  })
  assert.equal(firstBoard.handoffs[first].steeringID, leadMessage.id)
  assert.equal(firstBoard.handoffs[first].briefRevision, 0)
  assert.equal(firstBoard.handoffs[first].reviewState, 'pending')
  assert.deepEqual(await added(), [{ sessionID: a, project: firstProject, available: true }])
  const second = await dispatch(b, 'private', home, title)
  const secondProject = (await board(api, b)).project

  const goal = 'Audit release notes for support'
  const { ok, project: legacyProject } = await edit(api, legacy, { goal })
  assert.equal(ok, true)
  assert.equal(legacyProject.title, 'Renamed legacy workspace')
  assert.equal(legacyProject.goal, goal)
  assert.equal(legacyProject.revision, 1)
  assert.deepEqual((await edit(api, legacy, { goal }, legacyProject)).project, legacyProject)
  const staleEdit = await edit(api, legacy, { goal: 'Obsolete goal' })
  assert.equal(staleEdit.ok, false)
  assert.deepEqual(staleEdit.project, legacyProject)
  const instructions = 'Check citations against the fixture manual.'
  const pins = [{ label: 'Current manual', source: '/fixtures/manual.md' }]
  const savedInstructions = await edit(api, instructionsLead, { instructions })
  assert.equal(savedInstructions.ok, true)
  assert.equal(savedInstructions.project.instructions, instructions)
  const savedPins = await edit(api, pinsLead, { pins })
  assert.equal(savedPins.ok, true)
  assert.deepEqual(savedPins.project.pins, pins)
  const legacyOwners = await Promise.all([
    dispatch(legacy, 'legacy-project-dispatch-one', home, 'Original legacy assignment', 'op-orchestrator'),
    dispatch(instructionsLead, 'legacy-project-dispatch-two', home, 'Another legacy assignment', 'op-orchestrator'),
  ])
  const extraOwner = await dispatch(legacy, 'legacy-project-dispatch-three', home, 'Second legacy assignment', 'op-orchestrator')
  assert.deepEqual(new Set((await board(api, legacy)).roots.map(({ id }) => id)), new Set([legacyOwners[0], extraOwner]))
  const stray = await dispatch(decoy, 'stray', home, title)
  assert.equal((await board(api, decoy)).project, null)
  assert.deepEqual(new Set((await added()).map(({ sessionID }) => sessionID)), new Set([a, b, legacy, instructionsLead, pinsLead]))
  assert.deepEqual(await projects(api, other), [])
  const crossed = await api('rpc/crew/projects', { input: { directory: home, archived: false } }, other)
  assert.deepEqual(crossed.items, [])
  assert.equal((await edit(api, a, { goal: 'Wrong-directory update' }, firstProject, other)).ok, false)
  assert.deepEqual((await board(api, a)).project, firstProject)
  assert.deepEqual((await board(api, b)).project, secondProject)
  console.log('Verified project eligibility, three edit triggers, same-directory lead identity and cross-directory listing isolation')

  return { a, b, first, second, decoy, stray, instructionsLead }
}
export async function projectLifecycleChecks({ api, call, wait, a, b, first, second, instructionsLead, home, other, modelRequests }) {
  const tool = async (sessionID, marker, name, input) => JSON.parse(await call(sessionID, marker, 'execute', {
    code: `return await tools.${name}(${JSON.stringify(input)})`,
  }))
  const projectTool = (sessionID, marker, input) => tool(sessionID, marker, 'crew_project', input)
  const handoffTool = (sessionID, marker, input) => tool(sessionID, marker, 'crew_handoff', input)
  const pins = [
    { label: 'Relevant manual', source: `${other}/manual.md` },
    { label: 'Unrelated backlog', source: `${home}/unrelated-backlog.md` },
  ]
  const goal = 'Publish one audited release note.'
  const instructions = 'Use the agreed release-note style.'
  const before = (await board(api, a)).project
  const brief = await edit(api, a, { goal, instructions, pins }, before)
  assert.equal(brief.ok, true)
  assert.equal(brief.project.revision, before.revision + 1)
  const otherGoal = 'Draft a separate release note.'
  const separate = await edit(api, b, { goal: otherGoal }, (await board(api, b)).project)
  assert.equal(separate.ok, true)
  const separateBoard = await board(api, b)
  assert.deepEqual(separateBoard.roots.map(({ id }) => id), [second])
  assert.equal(separateBoard.project.goal, otherGoal)

  const criteria = ['Confirm the release-note link works.']
  const steerInput = (briefRevision, updatedAt, scope) => ({
    action: 'steer', ownerID: first, briefRevision, updatedAt, scope, criteria, pinSources: [pins[0].source],
  })
  const history = (id) => api(`session/${id}/message`)
  const steer = async (marker, project, scope) => {
    const read = await projectTool(a, `${marker}-read`, { action: 'read', ownerID: first })
    assert.equal(read.ok, true)
    assert.deepEqual(read.project, project)
    const result = await projectTool(a, marker, steerInput(project.revision, read.handoff.updatedAt, scope))
    assert.equal(result.ok, true, JSON.stringify(result))
    assert.equal(result.delivery, 'delivered')
    await wait(first)
    const messages = (await history(first)).filter((message) => message.type === 'user' && message.text.includes(scope))
    assert.equal(messages.length, 1)
    const [sent] = messages
    assert.equal(sent.id, result.handoff.steeringID)
    assert.equal(sent.metadata?.sessionOrigin?.sessionID, a)
    for (const value of [project.goal, project.instructions, ...criteria, pins[0].source, a, result.handoff.steeringID])
      assert.ok(sent.text.includes(value), `Forwarded assignment omitted ${value}`)
    assert.ok(!sent.text.includes(pins[1].source))
    assert.ok(!sent.text.includes(otherGoal))
    return result.handoff
  }
  const initial = await steer('project-steer-initial', brief.project, 'Review the original link.')
  const revised = await edit(api, a, { instructions: 'Verify the final public URL.' }, brief.project)
  assert.equal(revised.ok, true)
  assert.equal(revised.project.revision, brief.project.revision + 1)
  const prior = await steer('project-steer-revision', revised.project, 'Verify the destination before publication.')
  const archived = await edit(api, a, { archived: true }, revised.project)
  assert.equal(archived.ok, true)
  assert.deepEqual(archived.project, { ...revised.project, archived: true, updatedAt: archived.project.updatedAt })
  assert.notEqual(archived.project.updatedAt, revised.project.updatedAt)
  assert.deepEqual((await edit(api, a, { archived: true }, revised.project)).project, archived.project)
  assert.equal((await edit(api, a, { archived: false }, revised.project)).ok, false)
  const current = await steer('project-steer-followup', archived.project, 'Check the public HTTPS destination.')
  assert.notEqual(current.steeringID, prior.steeringID)
  assert.equal(current.briefRevision, prior.briefRevision)
  assert.equal((await board(api, a)).project.archived, true)
  assert.ok(!(await projects(api, home)).some((item) => item.sessionID === a))
  assert.deepEqual((await projects(api, home, true)).find((item) => item.sessionID === a), {
    sessionID: a, project: archived.project, available: true,
  })
  assert.equal((await projectTool(b, 'project-crossed-steer', steerInput(separate.project.revision, current.updatedAt, 'Wrong owner.'))).ok, false)
  assert.equal((await projectTool(a, 'project-stale-steer-token', steerInput(revised.project.revision, prior.updatedAt, 'An obsolete instruction.'))).ok, false)

  const evidence = [{ criterion: criteria[0], source: `${other}/link-check.txt` }]
  const report = ({ briefRevision, steeringID }) => ({
    sessionID: a,
    briefRevision,
    steeringID,
    summary: 'The published destination returned a successful response.',
    evidence,
    gaps: [],
    blocker: null,
    nextAction: 'Approve the release note.',
    reviewState: 'review',
  })
  const verify = ({ briefRevision, steeringID, updatedAt }) => ({ action: 'verify', ownerID: first, briefRevision, steeringID, updatedAt })
  const assignmentGroup = async (lead, directory) => {
    const { roots, decisions, project, handoffs } = await board(api, lead)
    const [assignment] = await loadPermissions(roots, (path, directory) => api(path.slice(5), undefined, directory))
    return group(assignment, await api('session/active', undefined, directory), decisions, project, handoffs)
  }
  assert.equal((await handoffTool(second, 'project-crossed-handoff', report(current))).ok, false)
  assert.equal((await handoffTool(first, 'project-stale-brief', report(initial))).ok, false)
  assert.equal((await handoffTool(first, 'project-stale-steering', report(prior))).ok, false)
  assert.equal((await projectTool(a, 'project-verify-pending', verify(current))).ok, false)
  assert.deepEqual((await board(api, a)).handoffs[first], current)
  const review = await handoffTool(first, 'project-review-current', report(current))
  assert.equal(review.ok, true, JSON.stringify(review))
  assert.equal(review.handoff.reviewState, 'review')
  assert.deepEqual(review.handoff.evidence, evidence)
  assert.deepEqual((await board(api, a)).handoffs[first], review.handoff)
  assert.equal(await assignmentGroup(a, other), 'Ready for review')
  const repeated = await handoffTool(first, 'project-review-repeat', report(current))
  assert.equal(repeated.ok, true)
  assert.deepEqual(repeated.handoff, review.handoff)
  const overwrite = await handoffTool(first, 'project-overwrite-review', {
    ...report(current), summary: 'Older progress', reviewState: 'working', updatedAt: current.updatedAt,
  })
  assert.equal(overwrite.ok, false)
  assert.deepEqual((await board(api, a)).handoffs[first], review.handoff)
  assert.equal((await projectTool(a, 'project-stale-verification', verify(prior))).ok, false)
  const accepted = await projectTool(a, 'project-verify-current', verify(review.handoff))
  assert.equal(accepted.ok, true, JSON.stringify(accepted))
  assert.equal(accepted.handoff.reviewState, 'verified')
  assert.deepEqual((await board(api, a)).handoffs[first], accepted.handoff)
  assert.equal(await assignmentGroup(a, other), 'Done')
  assert.deepEqual((await board(api, b)).handoffs, separateBoard.handoffs)
  assert.deepEqual((await board(api, b)).decisions, separateBoard.decisions)
  console.log('Verified scoped steering, selected pins, stale handoffs, and explicit review verification')

  const id = 'project-unanswered-choice'
  const question = 'When should support publish the release notes?'
  const choices = ['With the release', 'After rollout']
  const asked = await tool(first, 'project-ask-choice', 'crew_report', { action: 'ask', sessionID: a, id, question, choices })
  assert.equal(asked.ok, true)
  await wait(a)
  const escalated = await tool(a, 'project-escalate-choice', 'crew_report', {
    action: 'escalate', ownerID: first, id, revision: 1, basis: 'Publication timing needs the operator.',
  })
  assert.equal(escalated.ok, true)
  const decision = (await board(api, a)).decisions.find((item) => item.id === id)
  assert.equal(decision.stage, 'inbox')
  assert.equal(decision.choice, null)
  assert.equal(decision.ownerID, first)
  assert.equal(decision.question, question)
  assert.deepEqual(decision.choices, choices)
  assert.ok(!(await board(api, b)).decisions.some((item) => item.id === id))
  assert.equal(await assignmentGroup(a, other), 'Needs you')
  assert.equal(await assignmentGroup(b, home), 'Unknown')

  return async (workerID) => {
    const formPath = `session/${workerID}/form`
    const form = await api(formPath, {
      title: 'Resume after the fixture restart',
      fields: [{ key: 'answer', type: 'string', required: true }],
    }, other)
    const saved = await board(api, a)
    assert.equal(saved.roots[0].children.find(({ id }) => id === workerID).forms, 1)
    const separate = await board(api, b)
    const messages = (await history(first)).filter(({ type }) => type === 'user').map(({ id }) => id)
    const forms = await api(`session/${first}/form`)
    const permissions = await api(`session/${first}/permission`, undefined, other)
    const requests = modelRequests()
    return async (snapshot) => {
      const restored = await board(api, a)
      assert.deepEqual(restored.project, archived.project)
      assert.deepEqual(restored.handoffs, saved.handoffs)
      assert.deepEqual(restored.decisions, saved.decisions)
      assert.deepEqual(restored.roots.map(({ id }) => id), [first])
      assert.equal(restored.roots[0].forms, forms.length)
      assert.equal((await api(`session/${first}/permission`, undefined, other)).length, permissions.length)
      assert.deepEqual((await history(first)).filter(({ type }) => type === 'user').map(({ id }) => id), messages)
      assert.equal(modelRequests(), requests, 'Restart or project read triggered a model turn')
      assert.deepEqual(await board(api, b), separate)
      const nativeForms = await api(formPath, undefined, other)
      const survivingForm = nativeForms.find(({ id }) => id === form.id)
      assert.equal(restored.roots[0].children.find(({ id }) => id === workerID).forms, nativeForms.length)
      if (survivingForm) {
        assert.deepEqual(survivingForm, form)
        await api(`${formPath}/${form.id}/reply`, { answer: { answer: 'Continue' } }, other)
      }
      const projectKey = `project/${a}`
      const handoffKey = `handoff/${a}/${first}`
      const decisionKey = `messages/${a}/${first}/${id}`
      assert.equal(snapshot.after.schemaVersion, 2)
      for (const key of [projectKey, handoffKey, decisionKey, `dispatch/${a}/${first}`])
        assert.deepEqual(snapshot.after[key], snapshot.original[key], key)
      assert.equal(snapshot.after[`dispatch/${a}/${first}`], first)
      assert.deepEqual(snapshot.after[decisionKey].decision, decision)
      const { directory, ...storedProject } = snapshot.after[projectKey]
      const { steering, ...storedHandoff } = snapshot.after[handoffKey]
      assert.equal(directory, home)
      assert.deepEqual(storedProject, restored.project)
      assert.deepEqual(storedHandoff, restored.handoffs[first])
      assert.equal(steering.delivery, 'delivered')
      console.log('Verified compaction and restart preserve the project, assignment IDs, report evidence, unanswered inbox decision, and outgoing messages')

      assert.ok(!(await projects(api, home)).some((item) => item.sessionID === a))
      assert.deepEqual((await projects(api, home, true)).find((item) => item.sessionID === a), {
        sessionID: a, project: archived.project, available: true,
      })
      assert.deepEqual(await projects(api, other, true), [])
      const unarchived = await edit(api, a, { archived: false }, archived.project)
      assert.equal(unarchived.ok, true)
      assert.deepEqual(unarchived.project, { ...archived.project, archived: false, updatedAt: unarchived.project.updatedAt })
      assert.deepEqual((await projects(api, home)).find((item) => item.sessionID === a), {
        sessionID: a, project: unarchived.project, available: true,
      })
      assert.ok(!(await projects(api, home, true)).some((item) => item.sessionID === a))
      const missing = (await projects(api, home)).find((item) => item.sessionID === instructionsLead)
      assert.equal(missing.available, true)
      await api(`session/${instructionsLead}`, undefined, home, 'DELETE')
      assert.deepEqual((await projects(api, home)).find((item) => item.sessionID === instructionsLead), {
        ...missing, available: false,
      })
      assert.ok(!(await projects(api, other)).some((item) => item.sessionID === instructionsLead))
      assert.equal(modelRequests(), requests, 'Project routing, archive or unavailable reads triggered a model turn')
      console.log('Verified archived project identity across restart, unarchive, and route-scoped unavailable lead')
    }
  }
}
