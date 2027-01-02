import assert from 'node:assert/strict'
import crew from '../server.ts'

export async function fetchChecks() {
  const owners = Array.from({ length: 10 }, (_, i) => `ses_owner${i}`)
  const fetched = new Set()
  const count = async ({ sessionID }) => {
    fetched.add(sessionID)
    return []
  }
  const info = (id, updated) => ({ id, agent: id === 'ses_lead' ? 'crew-lead' : 'crew-coordinator', location: { directory: '/test' }, time: { updated } })
  const event = Promise.withResolvers()
  const received = Promise.withResolvers()
  const started = Promise.withResolvers()
  const resume = Promise.withResolvers()
  let pause = false
  let board
  const noop = () => {}
  const records = new Map([['schemaVersion', 2]])
  const ctx = {
    storage: {
      get: (key) => records.get(key),
      set: (key, value) => records.set(key, value),
      scan: ({ prefix }) => ({ entries: prefix.startsWith('dispatch/') ? owners.map((value) => ({ key: prefix + value, value })) : [] }),
    },
    session: {
      get: async ({ sessionID }) => info(sessionID, owners.indexOf(sessionID)),
      list: async ({ parentID }) => {
        if (pause && parentID === owners[2]) {
          started.resolve()
          await resume.promise
        }
        fetched.add(parentID)
        return { data: owners.includes(parentID) ? [info(`${parentID}_child`, 0)] : [] }
      },
      form: { list: count },
    },
    permission: { list: count },
    location: { directory: '/test' },
    rpc: { register: (_, handlers) => { board = handlers.board } },
    tool: { hook: noop, transform: noop },
    model: { list: () => ({ data: [] }) },
    agent: { transform: noop },
    command: { transform: noop },
    event: { subscribe: ({ signal }) => (async function* () {
      yield await event.promise
      received.resolve()
      await new Promise((resolve) => signal.addEventListener('abort', resolve))
    })() },
  }
  const cleanup = await crew.setup(ctx)
  try {
    const input = { sessionID: 'ses_lead' }
    await board(input)
    fetched.clear()
    const result = await board(input)
    assert.equal(result.olderCount, 2)
    for (const id of owners.slice(0, 2)) {
      assert.ok(!fetched.has(id))
      assert.ok(!fetched.has(`${id}_child`))
    }
    assert.equal((await board({ ...input, includeOlder: true })).roots.length, 10)
    pause = true
    const child = `${owners[0]}_child`
    ctx.session.form.list = async ({ sessionID }) => sessionID === child ? [{}] : []
    const refreshing = board(input)
    await started.promise
    event.resolve({ type: 'form.created', data: { form: { sessionID: child } } })
    await received.promise
    resume.resolve()
    assert.equal((await refreshing).roots[0].id, owners[0])
    const updated = await board(input)
    assert.equal(updated.roots[0].id, owners[0])
    assert.equal(updated.roots[0].children[0].forms, 1)
    const complete = () => board({ ...input, includeOlder: true })
    const first = async () => (await complete()).roots.find((root) => root.id === owners[0])
    ctx.session.form.list = async () => { throw new Error('Forms unavailable') }
    assert.equal((await first()).forms, null)
    ctx.session.form.list = count
    ctx.permission.list = async () => { throw new Error('Permissions unavailable') }
    assert.equal((await first()).permissions, null)
    ctx.permission.list = count
    ctx.session.list = async () => { throw new Error('Workers unavailable') }
    assert.equal((await first()).children, null)
    ctx.session.list = async ({ parentID }) => ({ data: [info(parentID, 0)] })
    assert.equal((await first()).children, null)
    ctx.session.list = async ({ parentID, cursor }) => {
      if (cursor) throw new Error('Next page unavailable')
      return owners.includes(parentID) ? { data: [info(parentID + '_kept', 0)], cursor: { next: 'next' } } : { data: [] }
    }
    const partial = await first()
    assert.equal(partial.childrenIncomplete, true)
    assert.equal(partial.children[0].id, owners[0] + '_kept')
    ctx.session.list = async () => ({ data: [] })
    assert.deepEqual((await first()).children, [])
  } finally {
    cleanup()
  }
}
