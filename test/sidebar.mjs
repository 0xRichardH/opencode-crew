import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

export async function sidebarChecks() {
  const ui = `export default new Proxy({}, {
    get: (_, kind) => (first, second) => ['text', 'icon'].includes(kind)
      ? { kind, content: first, props: second }
      : { kind, props: first, children: second },
  })`
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name === '@opencode/ui') return {
        url: `data:text/javascript,${encodeURIComponent(ui)}`,
        shortCircuit: true,
      }
      return next(['./row', './panel'].includes(name) ? `${name}.ts` : name, context)
    },
  })
  const tasks = []
  const opened = []
  const listed = []
  const first = Promise.withResolvers()
  const blocked = Promise.withResolvers()
  let slot
  let missing = false
  let needsYou = true
  let working = false
  let activityUnavailable = false
  let boardUnavailable = false
  let archived = true
  let archiveBlocked
  const signal = { Connect() {}, Fire() {}, Version() {} }
  const server = {
    Connected: signal,
    OnEvent: () => signal,
    async RequestAsync(method, path, body, options) {
      assert.equal(method, 'GET')
      if (path === '/api/session/active') {
        return { ok: !activityUnavailable, json: { data: working ? { ses_worker: {} } : {} } }
      }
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
        if (boardUnavailable) return { ok: false }
        const roots = needsYou ? [{ id: 'ses_owner', directory: '/worker', forms: 1, permissions: null, children: [] }] : []
        if (working) roots.push({
          id: 'ses_running', directory: '/worker', forms: 0, permissions: 0,
          children: [{ id: 'ses_worker', directory: '/worker', forms: 0, permissions: 0, children: [] }],
        })
        return { ok: true, json: { output: { project, roots, handoffs: {} } } }
      }
      if (method === 'project') {
        assert.equal(options.server, 'two')
        assert.equal(options.directory, '/b')
        assert.deepEqual(input, { sessionID: 'ses_archive', revision: 2, updatedAt: 5, archived: false })
        archived = false
        return { ok: true, json: { output: { ok: true } } }
      }
      assert.equal(method, 'projects')
      assert.equal(input.directory, options.directory)
      listed.push({ ...input, server: options.server })
      if (input.directory === '/a') {
        first.resolve()
        await blocked.promise
      }
      if (input.archived && archiveBlocked) await archiveBlocked.promise
      const archive = { project: { ...project, title: 'Archived project' }, sessionID: 'ses_archive', available: true }
      if (input.archived) {
        const items = archived && !input.after ? [archive] : []
        return { ok: true, json: { output: { items, next: items[0]?.sessionID } } }
      }
      const items = [{ project, sessionID: 'ses_beta', available: !missing }]
      if (input.after) return { ok: true, json: { output: { items: [] } } }
      if (!archived) items.push(archive)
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
    function nodes(node) {
      if (!node) return []
      return [node, ...(Array.isArray(node.children) ? node.children.flatMap(nodes) : [])]
    }
    const { rows } = await import('../gui/rows.ts')
    const worker = { id: 'worker', title: 'Worker', directory: '/b', forms: 0, permissions: 0, children: [] }
    const owner = { ...worker, id: 'owner', title: 'Owner', children: [worker] }
    const expandedWorkers = new Set()
    const renderRows = () => rows([owner], {
      section: 'Done', width: 380, active: {}, seen: {}, expanded: new Map(), handoffs: {}, expandedWorkers,
      toggle: (id) => expandedWorkers.has(id) ? expandedWorkers.delete(id) : expandedWorkers.add(id),
    })
    const disclosure = () => nodes(renderRows()[0]).find((node) => node.kind === 'iconButton')
    assert.deepEqual(renderRows().map((row) => row.props.key), ['owner'])
    assert.equal(disclosure().props.label, 'Show workers for Owner')
    disclosure().props.onPress()
    assert.deepEqual(renderRows().map((row) => row.props.key), ['owner', 'worker'])
    assert.equal(disclosure().props.label, 'Hide workers for Owner')
    disclosure().props.onPress()
    assert.deepEqual(renderRows().map((row) => row.props.key), ['owner'])

    const content = (value, tree = current()) => nodes(tree).find((node) => node.content === value)
    const control = (label, tree = current()) => nodes(tree).find((node) => node.props?.text === label)
    const archive = () => nodes(current()).find((node) => node.props?.title === 'Archive')
    const entry = () => nodes(current()).find((node) => node.props?.key === 'ses_beta')
    const refresh = () => nodes(current()).find((node) => node.props?.label === 'Refresh projects')
    const indicator = (label) => nodes(entry()).find((node) => node.props?.help === label)
    const page = (label, tree) => control(label, tree).props.onPress()
    assert.equal(content('/a'), undefined)
    assert.ok(content('Projects'))
    assert.equal(refresh().props.variant, 'ghost')
    assert.equal(archive().props.open, false)
    assert.equal(listed.some((call) => call.archived), false)
    assert.equal(entry().kind, 'row')
    assert.equal(content('/b', entry()).props.size, 13)
    assert.equal(content('/b', entry()).props.truncate, true)
    assert.ok(indicator('Needs you 1'))
    assert.ok(content('1', indicator('Needs you 1')))
    assert.equal(indicator('Requests unknown').content, 'warning')
    assert.equal(content('status-active', entry()), undefined)
    working = true
    page('Next page')
    await tasks.shift()()
    assert.ok(content('No projects'))
    page('First page')
    await tasks.shift()()
    assert.ok(indicator('Working 1'))
    assert.ok(content('status-active', indicator('Working 1')))
    assert.ok(content('1', indicator('Working 1')))
    assert.ok(indicator('Needs you 1'))
    assert.equal(indicator('Requests unknown').content, 'warning')
    activityUnavailable = true
    await refresh().props.onPress()
    assert.ok(indicator('Requests unknown · Activity unknown'))
    assert.equal(content('status-active', entry()), undefined)
    activityUnavailable = false
    boardUnavailable = true
    await refresh().props.onPress()
    assert.ok(indicator('Counts unavailable'))
    assert.equal(content('status-active', entry()), undefined)
    boardUnavailable = false
    working = false
    needsYou = false
    await refresh().props.onPress()
    assert.deepEqual(entry().children.filter(Boolean).map((node) => node.content), ['/b'])
    await entry().props.onPress()
    assert.deepEqual(opened, [{ server: 'two', sessionId: 'ses_beta' }])
    missing = true
    await entry().props.onPress()
    assert.equal(opened.length, 1)
    assert.ok(indicator('Unavailable'))
    assert.equal(entry().props.onPress, undefined)

    const pendingArchive = Promise.withResolvers()
    archiveBlocked = pendingArchive
    archive().props.onToggle({ open: true })
    const lateArchive = tasks.shift()()
    archive().props.onToggle({ open: false })
    assert.ok(entry())
    assert.equal(content('Archived project'), undefined)
    archiveBlocked = undefined
    archive().props.onToggle({ open: true })
    await tasks.shift()()
    assert.ok(content('Archived project', archive()))
    assert.equal(current().children.at(-1).props.title, 'Archive')
    page('Next page', archive())
    await tasks.shift()()
    pendingArchive.resolve()
    await lateArchive
    assert.ok(entry())
    assert.ok(content('No archived projects', archive()))
    assert.deepEqual(listed.at(-1), { directory: '/b', archived: true, after: 'ses_archive', server: 'two' })
    page('First page', archive())
    await tasks.shift()()
    const activePage = () => current().children.find((node) => content('/b', node))
    page('Next page', activePage())
    await tasks.shift()()
    assert.ok(content('Archived project', archive()))
    assert.ok(content('No projects'))
    assert.deepEqual(listed.at(-1), { directory: '/b', archived: false, after: 'ses_beta', server: 'two' })
    page('First page')
    await tasks.shift()()
    const restore = nodes(archive()).find((node) => node.props?.label === 'Unarchive Archived project')
    assert.equal(restore.kind, 'iconButton')
    await restore.props.onPress()
    assert.ok(content('No archived projects', archive()))
    assert.ok(content('Archived project', activePage()))
    render('one', '/b')
    assert.equal(nodes(render('one', '/b')).find((node) => node.props?.title === 'Archive').props.open, false)
    console.log('Verified sidebar status indicators, exact lead navigation, scope races, Archive paging and unarchive')
  } finally {
    hooks.deregister()
    delete globalThis.task
  }
}
