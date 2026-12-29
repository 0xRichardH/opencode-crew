import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

export async function sidebarChecks() {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === '@opencode/ui') return {
        url: 'data:text/javascript,export default new Proxy({}, { get: (_, kind) => (props, children) => ({kind, props, children}) })',
        shortCircuit: true,
      }
      return next(['./row', './panel'].includes(name) ? `${name}.ts` : name, context)
    },
  })
  const tasks = []
  const opened = []
  const first = Promise.withResolvers()
  const blocked = Promise.withResolvers()
  let slot
  let missing = false
  let working = false
  const signal = { Connect() {}, Fire() {}, Version() {} }
  const server = {
    Connected: signal,
    OnEvent: () => signal,
    async RequestAsync(method, path, body, options) {
      assert.equal(method, 'GET')
      if (path === '/api/session/active') return { ok: true, json: { data: working ? { ses_worker: {} } : {} } }
      if (path.endsWith('/permission')) {
        assert.equal(options.directory, '/worker')
        return { ok: false }
      }
      return { ok: !missing, json: { data: { id: 'ses_beta', agent: 'op-x', location: { directory: '/b' } } } }
    },
    async RpcAsync(id, method, input, options) {
      assert.equal(id, 'crew')
      const project = { title: options.directory, revision: 2, updatedAt: 5 }
      if (method === 'board') {
        assert.equal(input.includeOlder, true)
        const roots = [{ id: 'ses_owner', directory: '/worker', forms: 1, permissions: null, children: [] }]
        if (working) roots.push({
          id: 'ses_running', directory: '/worker', forms: 0, permissions: 0,
          children: [{ id: 'ses_worker', directory: '/worker', forms: 0, permissions: 0, children: [] }],
        })
        return { ok: true, json: { output: { project, roots, handoffs: {} } } }
      }
      assert.equal(method, 'projects')
      assert.equal(input.directory, options.directory)
      if (input.directory === '/a') {
        first.resolve()
        await blocked.promise
      }
      const items = [{ project, sessionID: 'ses_beta', available: !missing }]
      if (input.after) return { ok: true, json: { output: { items: [] } } }
      return { ok: true, json: { output: { items, next: 'ses_beta' } } }
    },
  }
  globalThis.task = { defer: (fn) => tasks.push(fn) }
  try {
    const { registerSidebar } = await import('../gui/sidebar.ts')
    registerSidebar({
      CreateSignal: () => signal,
      GetService: (name) => name === 'Server' ? server : { Open: (target) => opened.push(target) },
      AddSlot: (spec) => { slot = spec },
    })
    assert.equal(slot.at, 'sidebar.section')
    const render = (server, directory) => slot.render({}, { server, directory })
    render()
    assert.equal(tasks.length, 0)
    render('one', '/a')
    const late = tasks.shift()()
    await first.promise
    const current = () => render('two', '/b')
    current()
    await tasks.shift()()
    blocked.resolve()
    await late
    const view = JSON.stringify(current())
    assert.doesNotMatch(view, /"\/a"/)
    assert.match(view, /Needs you 1 · Working 0 · Review 0 · Unknown 0/)
    assert.match(view, /requests unknown/i)
    const entry = () => current().children.find((node) => node?.props?.key === 'ses_beta').children[0].props
    const page = (label) => current().children.at(-1).children.find((node) => node?.props?.text === label).props.onPress()
    assert.doesNotMatch(view, /status-active/)
    working = true
    page('Next page')
    await tasks.shift()()
    assert.match(JSON.stringify(current()), /No projects/)
    page('First page')
    await tasks.shift()()
    const busy = JSON.stringify(current())
    assert.match(busy, /status-active/)
    assert.match(busy, /Working 1/)
    assert.match(busy, /Needs you 1/)
    assert.match(busy, /requests unknown/i)
    await entry().onPress()
    assert.deepEqual(opened, [{ server: 'two', sessionId: 'ses_beta' }])
    missing = true
    await entry().onPress()
    assert.equal(opened.length, 1)
    assert.match(JSON.stringify(current()), /Unavailable/)
    assert.equal(entry().onPress, undefined)
    console.log('Verified sidebar scope, late server and directory results, partial counts and exact lead navigation')
  } finally {
    hooks.deregister()
    delete globalThis.task
  }
}
