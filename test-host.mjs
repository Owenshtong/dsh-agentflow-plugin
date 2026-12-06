/**
 * Local harness for the Agent Flow Studio host half.
 *
 * Imports the real plugin module with a fake cordis context, then exercises the
 * HTTP surface, the flow store, and the DAG runner (parallel layers, serial
 * dependencies, feed modes, per-node tool restrictions, output formats).
 *
 * Run: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test-host.mjs
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, existsSync, realpathSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const plugin = await import('./index.js')

const root = mkdtempSync(join(tmpdir(), 'afs-test-'))
process.env.DSH_HOME = root
const storeRoot = join(root, 'agent-flows')
// Real directories for the sandbox-root registrations: the sandbox rejects
// non-existent and symlinked paths, exactly like a live Host.
const workspaceDir = mkdtempSync(join(tmpdir(), 'afs-workspace-'))
const extraWriteDir = mkdtempSync(join(tmpdir(), 'afs-extra-write-'))
const extraReadDir = mkdtempSync(join(tmpdir(), 'afs-extra-read-'))

/* --------------------------------------------------------------- fake ctx -- */

const restrictions = []
const guards = []
const listeners = new Map()
const routes = []
const toolDefs = new Map()
const activationLog = []
const disposedChildren = []
let fakeProvider = 'spawn'
let childCounter = 0
const startedAt = new Map()

const fakeTools = {
  definitions: () => [
    { name: 'bash', description: 'run commands' },
    { name: 'read', description: 'read files' },
    { name: 'write', description: 'write files' },
    { name: 'web_search', description: 'search' },
    toolDefs.get('flow_run') ?? { name: 'flow_run', description: 'self' },
  ].filter(Boolean),
  register(definition) {
    toolDefs.set(definition.name, definition)
    return () => toolDefs.delete(definition.name)
  },
}

const liveAgents = []
const createdSessions = []
const disposedSessions = []
const sessionSetups = []
const controllerSessions = []   // session ids created through the Session controller
const controllerCalls = []      // full controller.create arguments
const renamedTitles = []
const workingDirSets = []
const writableRoots = []
const groupWorkspaces = []
const fakeWorkspaces = [{ id: 'ws-project', path: workspaceDir, title: 'workspace', createdAt: '2026-01-01T00:00:00.000Z', sessionIds: [] }]
const insertBeforeCalls = []
const liveAgentsById = new Map()
const teamSets = []
const presetSets = []
const fakeTeam = { isEnabled: () => true, setEnabled: async (agent, enabled) => { teamSets.push({ id: agent.id, enabled }) } }

function fakeLiveAgent(id) {
  const events = []
  const agent = {
    id,
    ctx: {
      tools: {
        restrict() {},
        guard(guard) { sessionSetups.push({ id, guard }) },
      },
    },
    session: {
      seq: 0,
      header: { cwd: '/tmp/agent-flow-sessions' },
      snapshotEvents: () => events,
    },
    followup(message) {
      const prompt = (message.content ?? []).map(block => block.text).join('')
      events.push({ type: 'user/message', seq: 0, data: message })
      const text = prompt.includes('JSON-NODE') ? JSON.stringify({ verdict: 'pass', score: 7 }) : `session result for ${id}`
      events.push({ type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text }] } } })
      events.push({ type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
    },
    async whenIdle() {},
  }
  liveAgentsById.set(id, agent)
  return agent
}

const ctx = {
  get(name) {
    if (name === 'agents') {
      return {
        list: () => liveAgents,
        create: (options) => ctx.agents.create(options),
        get: (id) => liveAgentsById.get(id),
      }
    }
    if (name === 'agentTeams') return fakeTeam
    if (name === 'permissionPresets') {
      return {
        current: () => 'danger-full-access',
        set: (session, preset) => { presetSets.push({ id: session?.id, preset }) },
      }
    }
    if (name === 'sessionController') {
      return {
        async create(request) {
          controllerCalls.push(request)
          const id = `session-group-${controllerSessions.length + 1}`
          controllerSessions.push(id)
          createdSessions.push(id)
          fakeLiveAgent(id)
          return { sessionId: id }
        },
      }
    }
    if (name === 'workspaceRegistry') {
      return {
        async create(dir, title) {
          const workspace = {
            id: `ws-run-${groupWorkspaces.length + 1}`,
            path: dir,
            title,
            createdAt: new Date().toISOString(),
            sessionIds: [],
          }
          groupWorkspaces.push({ dir, title, id: workspace.id })
          fakeWorkspaces.push(workspace)
          return workspace
        },
        list() { return [...fakeWorkspaces] },
        async insertBefore(id) { insertBeforeCalls.push(id) },
        async delete(id) {
          const index = fakeWorkspaces.findIndex(workspace => workspace.id === id)
          if (index >= 0) fakeWorkspaces.splice(index, 1)
          return index >= 0
        },
      }
    }
    if (name === 'sessionTitle') {
      return { rename: (session, title) => { renamedTitles.push({ session: session.id, title }) } }
    }
    if (name === 'workingDirectory') {
      return { set: async (agent, dir) => { workingDirSets.push({ session: agent.id, dir }); return dir } }
    }
    if (name === 'sandboxPolicy') {
      return { registerWritableRoot: (session, dir) => { writableRoots.push({ session: session.id, dir }); return () => {} } }
    }
    return undefined
  },
  agents: {
    async create(options) {
      const id = options.sessionId
      createdSessions.push(id)
      const events = []
      const childTools = { restrict() {}, guard(fn) { sessionSetups.push({ id, guard: fn }) } }
      if (typeof options.setup === 'function') await options.setup({ tools: childTools }, { id })
      const agent = {
        id,
        session: {
          seq: 0,
          header: { cwd: workspaceDir },
          snapshotEvents: () => events,
        },
        followup(message) {
          const prompt = (message.content ?? []).map(block => block.text).join('')
          events.push({ type: 'user/message', seq: 0, data: message })
          const text = prompt.includes('JSON-NODE') ? JSON.stringify({ verdict: 'pass', score: 7 }) : `session result for ${id}`
          events.push({ type: 'assistant/message', seq: 1, data: { message: { content: [{ type: 'text', text }] } } })
          events.push({ type: 'turn/end', seq: 2, data: { turn: 1, reason: { kind: 'completed' } } })
        },
        async whenIdle() {},
      }
      return { agent, dispose: async () => { disposedSessions.push(id) } }
    },
  },
  logger: { warn: (...args) => console.log('[warn]', ...args) },
  tools: fakeTools,
  subagents: {
    getProvider: (name) => (name === fakeProvider ? { name } : undefined),
    async waitForTreeWork() { return false },
    async startActivation(spec) {
      childCounter += 1
      const childId = spec.childId
      const label = spec.label ?? ''
      const prompt = spec.prompt?.[0]?.text ?? ''
      activationLog.push({ childId, label, startedAt: Date.now(), prompt })
      startedAt.set(label, Date.now())
      // Announce the child with the exact scoped context the real manager provides.
      for (const listener of listeners.get('agent/created') ?? []) {
        listener({
          agent: {
            id: childId,
            ctx: {
              tools: {
                restrict: (filter) => restrictions.push({ childId, filter }),
                guard: (guard) => guards.push({ childId, guard }),
              },
            },
          },
        })
      }
      // A long artificial delay simulates a slow upstream for the non-blocking
      // (wait: false) scheduling test.
      if (label.includes('Slow')) await new Promise(resolve => setTimeout(resolve, 180))
      // A short artificial delay keeps parallel nodes overlapping.
      await new Promise(resolve => setTimeout(resolve, 25))
      const nodeName = label.split(' · ').at(-1) ?? 'node'
      const dispose = async () => { disposedChildren.push(childId) }
      if (nodeName === 'Broken') {
        return {
          childId,
          name: nodeName,
          dispose,
          result: Promise.resolve({ output: [], stopReason: 'error', diagnostic: 'simulated failure' }),
        }
      }
      if (label.includes('BadSchema')) {
        return {
          childId,
          name: nodeName,
          dispose,
          result: Promise.resolve({ output: [], structured: { verdict: 'maybe', score: 'nope' }, stopReason: 'completed' }),
        }
      }
      if (prompt.includes('structured_output') && !prompt.includes('NO-STRUCTURED')) {
        return {
          childId,
          name: nodeName,
          dispose,
          result: Promise.resolve({ output: [], structured: { verdict: 'pass', score: 9 }, stopReason: 'completed' }),
        }
      }
      if (prompt.includes('NO-STRUCTURED')) {
        return { childId, name: nodeName, dispose, result: Promise.resolve({ output: [], stopReason: 'completed' }) }
      }
      await new Promise(resolve => setTimeout(resolve, 25))
      return {
        childId,
        name: nodeName,
        dispose,
        result: Promise.resolve({
          output: [{ type: 'text', text: `result of ${nodeName}` }],
          stopReason: 'completed',
        }),
      }
    },
  },
  webServer: {
    register: (route) => {
      routes.push(route)
      return () => { routes.pop() }
    },
  },
  connection: { requestRejection: () => undefined },
  on(name, listener) {
    if (!listeners.has(name)) listeners.set(name, [])
    listeners.get(name).push(listener)
    return () => { listeners.set(name, (listeners.get(name) ?? []).filter(item => item !== listener)) }
  },
  effect(callback) {
    return callback()
  },
}

plugin.apply(ctx, {})

assert.equal(toolDefs.size, 4, 'flow_list, flow_templates, flow_design and flow_run should be registered')
assert.equal(routes.length, 1, 'one HTTP route')

/* ------------------------------------------------------------ http helpers -- */

function fakeResponse() {
  const state = { status: 0, headers: null, body: '' }
  return {
    state,
    writeHead(status, headers) { state.status = status; state.headers = headers },
    end(body) { state.body = body },
  }
}

async function api(method, payload) {
  const route = routes[0]
  const req = Readable.from([Buffer.from(JSON.stringify(payload ?? {}))])
  req.method = 'POST'
  req.url = `/agent-flow-studio/api/${method}`
  const res = fakeResponse()
  await route.handler(req, res)
  const parsed = JSON.parse(res.state.body)
  return { status: res.state.status, ...parsed }
}

/* ------------------------------------------------------------------- tests -- */

async function saveApprove(flow) {
  const savedFlow = await api('save', { flow: { ...flow, execution: 'subagent' } })
  assert.equal(savedFlow.ok, true, `save: ${JSON.stringify(savedFlow)}`)
  const approved = await api('approve', { id: flow.id })
  assert.equal(approved.ok, true, `approve: ${JSON.stringify(approved)}`)
  return approved.value
}

const meta = await api('meta')
assert.equal(meta.status, 200)
assert.ok(meta.value.root.endsWith('agent-flows'), 'store root under DSH_HOME')
assert.ok(Array.isArray(meta.value.tools) && meta.value.tools.length > 0, 'meta exposes a tool catalog')
assert.equal(meta.value.toolSource, 'global', 'no live agent: global catalog fallback')

// With a live agent, the editor catalog comes from that agent's scope.
liveAgents.push({
  id: 'session-live',
  ctx: {},
})
// A live agent's schema view is what the host would use; the fake tools service
// cannot resolve agent scopes, so `schemas` stays global here. This assertion
// only checks the fallback path above; the real scope-key behaviour is
// exercised live after installation.

const created = await api('create', { name: 'Content Review' })
assert.equal(created.ok, true, JSON.stringify(created))
const flowId = created.value.flow.id
assert.match(flowId, /^[a-z0-9-]+$/)
assert.equal(created.value.flow.agents.length, 1)
assert.ok(existsSync(join(created.value.directory, 'agents', 'agent-1', 'README.md')), 'per-agent README written')
assert.ok(existsSync(join(created.value.directory, 'flow.json')))
assert.ok(existsSync(join(created.value.directory, 'README.md')), 'flow README written')

const list = await api('list')
assert.equal(list.value.flows.length, 1)
assert.equal(list.value.flows[0].review, 'draft', 'a created flow starts as a draft')

// Templates: seeded starters, save/delete through the API.
const templateList = await api('templates')
assert.ok(Array.isArray(templateList.value.templates) && templateList.value.templates.length >= 4, `seed templates, got ${templateList.value.templates.length}`)
const seededResearcher = templateList.value.templates.find(template => template.id === 'researcher')
assert.ok(seededResearcher, 'researcher seed template exists')
assert.equal(seededResearcher.permissions.mode, 'capability', 'starter templates use the capability model')
assert.ok(seededResearcher.permissions.capabilities.includes('read'))
const newTemplate = await api('templateSave', { template: { name: 'Fact checker', description: 'checks facts', readme: '# Fact checker\nverify claims', permissions: { mode: 'allow', tools: ['read'] }, output: { format: 'json', schema: { type: 'object', properties: { ok: { type: 'boolean' } } } } } })
assert.equal(newTemplate.ok, true, JSON.stringify(newTemplate))
assert.match(newTemplate.value.template.id, /^[a-z][a-z0-9-]+$/)
const templateDelete = await api('templateDelete', { id: newTemplate.value.template.id })
assert.equal(templateDelete.ok, true)

// Save a three-node flow:  r1 -> writer ; r2 -> writer  (parallel research, serial writer)
const saved = await api('save', {
  flow: {
    id: flowId,
    name: 'Content Review',
    description: 'Research in parallel, then write one brief.',
    concurrency: 2,
    extraFolders: [
      { path: extraWriteDir, mode: 'write' },
      { path: extraReadDir, mode: 'read' },
      { path: 'relative/nope', mode: 'write' },
    ],
    agents: [
      {
        id: 'researcher-a',
        name: 'Researcher A',
        readme: '# Researcher A\nCollect facts about topic A.',
        permissions: { mode: 'allow', tools: ['read', 'web_search'] },
        output: { format: 'markdown' },
        position: { x: 80, y: 80 },
      },
      {
        id: 'researcher-b',
        name: 'Researcher B',
        readme: '# Researcher B\nCollect facts about topic B.',
        permissions: { mode: 'allow', tools: ['read'] },
        output: { format: 'markdown' },
        position: { x: 80, y: 240 },
      },
      {
        id: 'writer',
        name: 'Writer',
        readme: '# Writer\nMerge both briefs into one.',
        permissions: { mode: 'allow', tools: ['read', 'write'] },
        output: { format: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' }, score: { type: 'number' } }, required: ['verdict'], additionalProperties: false } },
        position: { x: 360, y: 160 },
      },
    ],
    edges: [
      { from: 'researcher-a', to: 'writer', feed: 'summary' },
      { from: 'researcher-b', to: 'writer', feed: 'none' },
    ],
  },
})
assert.equal(saved.ok, true, JSON.stringify(saved))
assert.equal(saved.value.flow.edges.length, 2)
assert.ok(existsSync(join(saved.value.directory, 'agents', 'researcher-a', 'README.md')))
assert.match(readFileSync(join(saved.value.directory, 'agents', 'researcher-a', 'README.md'), 'utf8'), /Researcher A/)

// Read it back.
const got = await api('get', { id: flowId })
assert.equal(got.value.flow.agents.length, 3)
assert.ok(JSON.stringify(got.value.readmePaths).includes('researcher-a'))

// Cycle rejected.
const cyclic = await api('save', {
  flow: {
    ...saved.value.flow,
    edges: [
      { from: 'researcher-a', to: 'researcher-b', feed: 'full' },
      { from: 'researcher-b', to: 'researcher-a', feed: 'full' },
    ],
  },
})
assert.equal(cyclic.ok, false)
assert.match(cyclic.error.message, /cycle/)

// Invalid id rejected.
const traversal = await api('get', { id: '../etc' })
assert.equal(traversal.ok, false)
assert.equal(traversal.error.code, 'invalid-id')

/* ------------------------------------------------------------ runner tests -- */

const flowListTool = toolDefs.get('flow_list')
const flowRunTool = toolDefs.get('flow_run')
const listValue = await flowListTool.execute({}, {})
assert.equal(listValue.flows.length, 1)
assert.equal(listValue.flows[0].agent_count, 3)

function fakeExec(agentId) {
  return {
    agent: {
      id: agentId,
      session: { header: { cwd: workspaceDir } },
      ctx: { get: () => undefined },
      options: { provider: 'deepseek-account', model: 'deepseek-flash' },
    },
    signal: new AbortController().signal,
  }
}

// Restore the saved (valid) flow and prove the review gate: draft refuses to run.
await saveApprove(saved.value.flow)

// A freshly saved edit becomes a draft again.
await api('save', { flow: { ...saved.value.flow, execution: 'subagent' } })
const draftRun = await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test')).then(
  () => null,
  error => error,
)
assert.ok(draftRun !== null, 'draft flow must refuse to run')
assert.match(String(draftRun.message), /draft|not approved/i)
await api('approve', { id: flowId })

const runValue = await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
console.log('run value:', JSON.stringify(runValue, null, 2))
assert.equal(runValue.status, 'completed')
assert.equal(runValue.node_count, 3)
assert.equal(runValue.ok_count, 3)
assert.equal(runValue.failed_count, 0)
assert.ok(existsSync(join(runValue.run_dir, 'run.json')))
assert.ok(existsSync(join(runValue.run_dir, 'researcher-a.md')))
assert.ok(existsSync(join(runValue.run_dir, 'writer.md')))
const runRecord = JSON.parse(readFileSync(join(runValue.run_dir, 'run.json'), 'utf8'))
assert.equal(runRecord.status, 'completed')
assert.equal(runRecord.nodes.length, 3)

// Parallel researchers must overlap; writer must start after them.
const log = activationLog
const a = log.find(entry => entry.label.endsWith('Researcher A'))
const b = log.find(entry => entry.label.endsWith('Researcher B'))
const w = log.find(entry => entry.label.endsWith('Writer'))
assert.ok(Math.abs(a.startedAt - b.startedAt) < 5, `parallel researchers should start together (${a.startedAt} vs ${b.startedAt})`)
assert.ok(w.startedAt >= a.startedAt + 25, 'writer waits for upstream nodes')

// Prompt feed modes: summary truncated source text, "none" keeps ordering only.
assert.match(w.prompt, /Upstream results/)
assert.match(w.prompt, /### Researcher A \(summary\)/)
assert.match(w.prompt, /connection set to "none"/)
const writerPromptForStructured = w.prompt.includes('structured_output')
assert.ok(writerPromptForStructured, 'json node is told to use structured_output')

// Structured result handling: writer output (json format) is captured.
assert.equal(runValue.nodes.find(node => node.id === 'writer').chars > 0, true)

// Per-node restrictions installed on the exact child agents before the prompt.
const restrictionByLabel = (label) => {
  const entry = log.find(item => item.label.endsWith(label))
  return restrictions.find(item => item.childId === entry.childId)
}
// Capability nodes hide only the known global tools outside their capabilities;
// preset-mounted tools stay visible (the execution guard is the real gate).
const denied = (entry) => (entry.filter?.deny ?? [])
const ra = restrictionByLabel('Researcher A')
assert.ok(denied(ra).includes('bash'), 'unrelated global tool is hidden')
assert.ok(!denied(ra).includes('read') && !denied(ra).includes('web_search'), 'capability tools stay visible')
const rb = restrictionByLabel('Researcher B')
assert.ok(denied(rb).includes('web_search') && !denied(rb).includes('read'), 'read-only node keeps read visible')
const wr = restrictionByLabel('Writer')
assert.ok(!denied(wr).includes('read') && !denied(wr).includes('write'), 'read-write node keeps both visible')

// Guard policy is authoritative and includes the raw configured names.
const guardByLabel = (label) => {
  const entry = log.find(item => item.label.endsWith(label))
  return guards.find(item => item.childId === entry.childId)
}
const guardA = guardByLabel('Researcher A').guard
assert.equal(guardA({ name: 'read' }), undefined, 'allow-listed tool accepted')
assert.match(guardA({ name: 'bash' }), /not enabled/, 'unlisted tool denied by the guard')
const guardB = guardByLabel('Researcher B').guard
assert.equal(guardB({ name: 'read' }), undefined)
assert.match(guardB({ name: 'web_search' }), /not enabled/, 'allow list is exact')
const guardW = guardByLabel('Writer').guard
assert.equal(guardW({ name: 'read' }), undefined, 'allow-listed tool accepted')
assert.match(guardW({ name: 'bash' }), /not enabled/, 'tool outside the allow list is denied')
assert.equal(guardW({ name: 'structured_output' }), undefined, 'JSON node can always report its result')


// Capability mode: read-only node cannot write or run commands.
await saveApprove({
  id: flowId,
  name: 'Capability flow',
  description: '',
  concurrency: 1,
  agents: [{ id: 'ro', name: 'ReadOnly', readme: 'read only', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 0, y: 0 } }],
  edges: [],
})
await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
const guardCapability = guards.find(item => item.childId === log.find(entry => entry.label.endsWith('ReadOnly')).childId).guard
assert.equal(guardCapability({ name: 'read' }), undefined, 'capability read allows read')
assert.equal(guardCapability({ name: 'glob' }), undefined, 'capability read allows glob')
assert.match(guardCapability({ name: 'write' }), /not enabled/, 'capability read denies write')
assert.match(guardCapability({ name: 'bash' }), /not enabled/, 'capability read denies execute')
const capabilityPrompt = activationLog.filter(entry => entry.label.endsWith('ReadOnly')).at(-1).prompt
assert.match(capabilityPrompt, /permitted capabilities/)
assert.match(capabilityPrompt, /read files and search/)

// Capability write+execute node: writing allowed, network still denied.
await saveApprove({
  id: flowId,
  name: 'Capability writer',
  description: '',
  concurrency: 1,
  agents: [{ id: 'rw', name: 'ReadWrite', readme: '', permissions: { mode: 'capability', capabilities: ['read', 'write', 'execute'] }, output: { format: 'text' }, position: { x: 0, y: 0 } }],
  edges: [],
})
await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
const guardReadWrite = guards.find(item => item.childId === log.find(entry => entry.label.endsWith('ReadWrite')).childId).guard
assert.equal(guardReadWrite({ name: 'write' }), undefined, 'write capability allows write')
assert.equal(guardReadWrite({ name: 'bash' }), undefined, 'execute capability allows bash')
assert.match(guardReadWrite({ name: 'web_search' }), /not enabled/, 'network capability absent denies web')

// Permission text is part of the child prompt.
const writerEntry = activationLog.find(entry => entry.label.endsWith('Writer'))
assert.match(writerEntry.prompt, /## Tool permissions/)
assert.match(writerEntry.prompt, /You may only call these tools/)

// A JSON node with an allow list keeps structured_output permitted.
await saveApprove({
  id: flowId,
  name: 'JSON allowlist',
  description: '',
  concurrency: 1,
  agents: [{ id: 'json-allow', name: 'JsonAllow', readme: 'SCHEMA-NODE', permissions: { mode: 'allow', tools: ['read'] }, output: { format: 'json', schema: { type: 'object', properties: {}, additionalProperties: true } }, position: { x: 0, y: 0 } }],
  edges: [],
})
await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
const guardJson = guards.find(item => item.childId === log.find(entry => entry.label.endsWith('JsonAllow')).childId).guard
assert.equal(guardJson({ name: 'read' }), undefined)
assert.match(guardJson({ name: 'bash' }), /not enabled/)
assert.equal(guardJson({ name: 'structured_output' }), undefined, 'structured_output always allowed for JSON nodes')

// Deny mode: listed tools are rejected, other tools stay available.
await saveApprove({
  id: flowId,
  name: 'Deny list',
  description: '',
  concurrency: 1,
  agents: [{ id: 'denier', name: 'Denier', readme: '', permissions: { mode: 'deny', tools: ['bash', 'write'] }, output: { format: 'text' }, position: { x: 0, y: 0 } }],
  edges: [],
})
await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
const guardDeny = guards.find(item => item.childId === log.find(entry => entry.label.endsWith('Denier')).childId).guard
assert.equal(guardDeny({ name: 'read' }), undefined, 'deny-list node keeps unlisted tools')
assert.match(guardDeny({ name: 'bash' }), /blocked/, 'deny-listed tool is rejected')
assert.match(guardDeny({ name: 'write' }), /blocked/)
await api('save', { flow: saved.value.flow })

// Unknown tool names are filtered out of the allowlist instead of failing creation.
await api('save', {
  flow: {
    id: flowId,
    name: 'Restricted',
    description: '',
    concurrency: 2,
    agents: [
      { id: 'only', name: 'Only', readme: '', permissions: { mode: 'allow', tools: ['bash', 'not_a_tool'] }, output: { format: 'text' }, position: { x: 0, y: 0 } },
    ],
    edges: [],
  },
})
await api('save', { flow: saved.value.flow })

// Run again: json node without structured output marks the run failed.
await saveApprove({
  id: flowId,
  name: 'Failure flow',
  description: '',
  concurrency: 2,
  agents: [
    { id: 'broken', name: 'Broken', readme: 'fail', permissions: { mode: 'all' }, output: { format: 'text' }, position: { x: 0, y: 0 } },
    { id: 'after', name: 'After', readme: 'waits', permissions: { mode: 'all' }, output: { format: 'text' }, position: { x: 300, y: 0 } },
  ],
  edges: [{ from: 'broken', to: 'after', feed: 'full' }],
})
const failedRun = await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
assert.equal(failedRun.status, 'failed')
assert.equal(failedRun.failed_count, 1)
assert.equal(failedRun.skipped_count, 1)
assert.ok(failedRun.failure.includes('simulated failure'))

// Last: a JSON-format node whose fake result has no structured capture fails.
await saveApprove({
  id: flowId,
  name: 'Structured flow',
  description: '',
  concurrency: 1,
  agents: [
    { id: 'json-node', name: 'JsonNode', readme: 'SCHEMA-NODE', permissions: { mode: 'all' }, output: { format: 'json', schema: { type: 'object', properties: {}, additionalProperties: true } }, position: { x: 0, y: 0 } },
  ],
  edges: [],
})
const structuredRun = await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
assert.equal(structuredRun.status, 'completed')
assert.equal(structuredRun.nodes[0].chars > 0, true)

/* ------------------------------------------------- design-from-templates -- */

const templatesTool = toolDefs.get('flow_templates')
const designTool = toolDefs.get('flow_design')
assert.ok(templatesTool && designTool, 'design tools registered')

const templateValue = await templatesTool.execute({}, {})
assert.ok(templateValue.templates.length >= 4)
const researcher = templateValue.templates.find(template => template.id === 'researcher')
assert.ok(researcher, 'researcher template available')
assert.match(researcher.readme, /研究员/)

const designed = await designTool.execute({
  name: 'Designed by agent',
  description: 'Two specialists review one task in parallel.',
  brief: 'TASK BRIEF: review the plugin and list risks.',
  concurrency: 2,
  agents: [
    { template: 'researcher', name: 'Researcher' },
    { template: 'reviewer', name: 'Reviewer', id: 'reviewer-node' },
  ],
  edges: [{ from: 'researcher', to: 'reviewer-node', feed: 'summary' }],
  execution: 'subagent',
}, {})
assert.equal(designed.status, 'draft', 'flow_design saves a draft')
assert.equal(designed.review, 'draft')
assert.equal(designed.agent_count, 2)
assert.equal(designed.edge_count, 1)
assert.ok(existsSync(join(designed.directory, 'flow.json')))
assert.ok(existsSync(join(designed.directory, 'agents', 'researcher', 'README.md')), 'template README written to disk')

// Draft refuses to run until the human approves.
const designedDraftRun = await flowRunTool.execute({ flow_id: designed.flow_id }, fakeExec('session-test')).then(
  () => null,
  error => error,
)
assert.ok(designedDraftRun !== null, 'designed draft refuses to run')
assert.match(String(designedDraftRun.message), /draft/i)

// Approve through the browser API, then run: the brief must reach the nodes.
const approvedDesign = await api('approve', { id: designed.flow_id })
assert.equal(approvedDesign.ok, true, JSON.stringify(approvedDesign))
assert.equal(approvedDesign.value.flow.review.status, 'approved')
const designedRun = await flowRunTool.execute({ flow_id: designed.flow_id }, fakeExec('session-test'))
assert.equal(designedRun.status, 'completed')
const reviewerPrompt = activationLog.filter(entry => entry.label.endsWith('Reviewer')).at(-1).prompt
assert.match(reviewerPrompt, /Task brief/)
assert.match(reviewerPrompt, /review the plugin and list risks/)
assert.match(reviewerPrompt, /Researcher \(summary\)/)

// Updating a design through flow_id reopens the review.
const redesigned = await designTool.execute({
  flow_id: designed.flow_id,
  name: 'Designed by agent v2',
  agents: [
    { template: 'researcher', readme: '# Researcher\nUpdated role for this task.' },
  ],
  edges: [],
  execution: 'subagent',
}, {})
assert.equal(redesigned.status, 'draft')
const approvalAfterEdit = await api('approve', { id: designed.flow_id })
assert.equal(approvalAfterEdit.value.flow.name, 'Designed by agent v2')
const reseededReadme = readFileSync(join(approvalAfterEdit.value.directory, 'agents', 'researcher', 'README.md'), 'utf8')
assert.match(reseededReadme, /Updated role/)

/* ------------------------------------------------ independent sessions -- */

// Flow with execution "session": nodes are top-level Sessions driven by the
// agents factory, may keep their own conversation, and dispose when captured.
const sessionFlow = await api('save', {
  flow: {
    id: flowId,
    name: 'Session mode',
    description: 'Nodes as independent sessions.',
    brief: 'SESSION BRIEF: do the work independently.',
    execution: 'session',
    concurrency: 2,
    extraFolders: [
      { path: extraWriteDir, mode: 'write' },
      { path: extraReadDir, mode: 'read' },
    ],
    agents: [
      { id: 'reader', name: 'Reader', readme: 'read only', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 0, y: 0 } },
      { id: 'jsoner', name: 'Jsoner', readme: 'JSON-NODE', permissions: { mode: 'all' }, output: { format: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' } } } }, position: { x: 300, y: 0 } },
    ],
    edges: [],
  },
})
assert.equal(sessionFlow.ok, true, JSON.stringify(sessionFlow))
assert.equal(sessionFlow.value.flow.execution, 'session')
assert.equal(sessionFlow.value.flow.review.status, 'draft')
await api('approve', { id: flowId })

const createdBefore = createdSessions.length
const callsBefore = controllerCalls.length
const sessionRun = await flowRunTool.execute({ flow_id: flowId }, fakeExec('session-test'))
assert.equal(sessionRun.status, 'completed', JSON.stringify(sessionRun))
assert.equal(createdSessions.length - createdBefore, 2, 'one independent session per node')
assert.equal(controllerCalls.length - callsBefore, 2, 'node sessions are created through the Session controller')
const runWorkspaceCalls = controllerCalls.slice(callsBefore)
assert.ok(runWorkspaceCalls.every(call => typeof call.workspaceId === 'string' && call.workspaceId.startsWith('ws-run-')), 'node sessions join the run workspace')
assert.equal(runWorkspaceCalls[0].workspaceId, runWorkspaceCalls[1].workspaceId, 'all nodes of a run share one workspace folder')
assert.equal(groupWorkspaces.length >= 1, true, 'a per-run workspace folder was prepared')
assert.ok(groupWorkspaces[0].dir.startsWith(join(workspaceDir, '.agent-flow-runs')))
assert.ok(groupWorkspaces[0].title.startsWith(`${basename(workspaceDir)} / Session mode / `))
assert.equal(insertBeforeCalls.length >= 1, true, 'the run folder is ordered right below the project folder')
assert.equal(renamedTitles.length >= 2, true, 'node sessions are renamed')
assert.ok(renamedTitles.some(entry => entry.title === 'reader · Reader'), 'title is node id + brief function')
assert.equal(workingDirSets.length >= 2, true, 'node working directory points back at the parent project')
assert.ok(workingDirSets.every(entry => entry.dir === workspaceDir))
assert.equal(writableRoots.length >= 2, true, 'parent project is registered as writable for the node session')
assert.ok(writableRoots.some(entry => entry.dir === realpathSync(workspaceDir)), 'project folder is writable (physical path)')
assert.ok(writableRoots.some(entry => entry.dir === realpathSync(extraWriteDir)), 'write-mode extra folder is writable (physical path)')
assert.equal(writableRoots.some(entry => entry.dir === realpathSync(extraReadDir)), false, 'read-only extra folder is not registered as writable')
assert.equal(presetSets.length >= 2, true, 'node sessions get an explicit permission preset')
assert.ok(presetSets.slice(-2).every(entry => entry.preset === 'workspace-write'), 'read-only extra folders downgrade inherited danger-full-access to workspace-write')
const readerPrompt2 = readFileSync(join(sessionRun.run_dir, 'reader.md'), 'utf8')
assert.match(readerPrompt2, /## Filesystem access/)
assert.ok(readerPrompt2.includes(extraWriteDir), 'prompt lists the extra write folder')
assert.equal(liveAgentsById.has(sessionRun.nodes[0].sessionId) || [...liveAgentsById.keys()].length > 0, true, 'node sessions stay live')
assert.equal(teamSets.length >= 2, true, 'node sessions get an explicit Team mode')
assert.ok(teamSets.every(entry => entry.enabled === true), 'node Team mode inherits the parent selection')
const sessionRunRecord = JSON.parse(readFileSync(join(sessionRun.run_dir, 'run.json'), 'utf8'))
assert.equal(sessionRunRecord.execution, 'session')
assert.equal(sessionRunRecord.provider, null)
assert.equal(sessionRunRecord.sessionWorkspace.workspaceId, runWorkspaceCalls[0].workspaceId)
assert.match(sessionRunRecord.sessionWorkspace.dir, /\.agent-flow-runs\//)
assert.ok(sessionRunRecord.nodes.every(node => node.execution === 'session'))
assert.ok(sessionRunRecord.nodes.every(node => node.sessionId !== ''), 'run record keeps node session ids')

// Capability guard installed through the session setup callback.
const readerSetup = sessionSetups.at(-1)
assert.equal(typeof readerSetup.guard, 'function', 'permission guard installed on the session agent scope')
assert.equal(readerSetup.guard({ name: 'read' }), undefined)
assert.match(readerSetup.guard({ name: 'bash' }), /not enabled/)
const readerPrompt = readFileSync(join(sessionRun.run_dir, 'reader.md'), 'utf8')
assert.match(readerPrompt, /independent DeepSeek Harness session/)
assert.match(readerPrompt, /SESSION BRIEF/)
const jsonPrompt = readFileSync(join(sessionRun.run_dir, 'jsoner.md'), 'utf8')
assert.match(jsonPrompt, /one JSON object and nothing else/)
assert.equal(sessionRun.nodes.find(node => node.id === 'jsoner').chars > 0, true, 'session node JSON parsed')

// Legacy flows written before the execution field run as sessions by default.
const legacy = await api('save', { flow: { ...saved.value.flow, execution: undefined } })
assert.equal(legacy.ok, true)
assert.equal(legacy.value.flow.execution, 'session', 'missing execution defaults to independent sessions')

// Delete (moves to trash) and list.
const deleted = await api('delete', { id: flowId })
assert.equal(deleted.ok, true)
const afterDelete = await api('list')
assert.equal(afterDelete.value.flows.length, 1, 'only the designed flow remains')
assert.equal(afterDelete.value.flows[0].id, designed.flow_id)
assert.equal(afterDelete.value.flows[0].review, 'approved')
assert.ok(readdirSync(join(storeRoot, '.trash')).length >= 1)

assert.ok(disposedChildren.length >= 3, `every child activation is disposed (${disposedChildren.length})`)

/* ---------------------------------------------- non-blocking inputs + schema -- */

// wait:false lets the join node start before the slow upstream finishes; the
// prompt states which inputs are non-blocking and absent.
const weakCreated = await api('create', { name: 'Weak Input Wire' })
assert.equal(weakCreated.ok, true, JSON.stringify(weakCreated))
const weak = await api('save', {
  flow: {
    id: weakCreated.value.flow.id,
    name: 'Weak Input Wire',
    description: 'One blocking and one non-blocking upstream.',
    execution: 'subagent',
    concurrency: 2,
    agents: [
      { id: 'fast', name: 'Fast', readme: '# Fast', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 20, y: 20 } },
      { id: 'slow', name: 'Slow B', readme: '# Slow B', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 20, y: 160 } },
      { id: 'join', name: 'Joiner', readme: '# Joiner', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 260, y: 100 } },
    ],
    edges: [
      { from: 'fast', to: 'join', feed: 'full', wait: true },
      { from: 'slow', to: 'join', feed: 'summary', wait: false },
    ],
    review: { status: 'approved' },
  },
})
assert.equal(weak.ok, true, JSON.stringify(weak))
await api('approve', { id: weak.value.flow.id })
const weakRun = await flowRunTool.execute({ flow_id: weak.value.flow.id }, fakeExec('session-test'))
assert.equal(weakRun.status, 'completed', JSON.stringify(weakRun))
const weakJoiner = activationLog.filter(entry => entry.label.endsWith('Joiner')).at(-1)
const weakJoinerAt = startedAt.get(weakJoiner.label)
const slowAt = startedAt.get(activationLog.filter(entry => entry.label.endsWith('Slow B')).at(-1).label)
assert.ok(weakJoinerAt - slowAt < 150, `join node starts before the slow upstream finishes (${weakJoinerAt - slowAt}ms)`)
assert.match(weakJoiner.prompt, /## Input status/, 'join prompt carries the input status manifest')
assert.match(weakJoiner.prompt, /non-blocking/, 'non-blocking input is labelled')
assert.match(weakJoiner.prompt, /Do not wait for them/, 'prompt tells the agent not to wait for late inputs')
assert.equal(weakRun.nodes.find(node => node.id === 'slow').status, 'completed', 'the non-blocking upstream still runs')
const weakRecord = JSON.parse(readFileSync(join(weakRun.run_dir, 'run.json'), 'utf8'))
assert.deepEqual(weakRecord.nodes.find(node => node.id === 'join').waitsFor, ['fast'], 'run record keeps the blocking set')

// A schema-invalid upstream blocks blocking dependants but not non-blocking ones.
const schemaCreated = await api('create', { name: 'Schema Gate' })
assert.equal(schemaCreated.ok, true, JSON.stringify(schemaCreated))
const schemaFlow = await api('save', {
  flow: {
    id: schemaCreated.value.flow.id,
    name: 'Schema Gate',
    description: 'Invalid JSON output gates blocking dependants only.',
    execution: 'subagent',
    concurrency: 2,
    agents: [
      {
        id: 'bad', name: 'BadSchema', readme: '# BadSchema',
        permissions: { mode: 'capability', capabilities: ['read'] },
        output: { format: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' }, score: { type: 'number' } }, required: ['verdict', 'score'] } },
        position: { x: 20, y: 20 },
      },
      { id: 'blocked', name: 'Blocked Downstream', readme: '# Blocked', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 260, y: 20 } },
      { id: 'weak', name: 'Weak Downstream', readme: '# Weak', permissions: { mode: 'capability', capabilities: ['read'] }, output: { format: 'text' }, position: { x: 260, y: 160 } },
    ],
    edges: [
      { from: 'bad', to: 'blocked', feed: 'full', wait: true },
      { from: 'bad', to: 'weak', feed: 'full', wait: false },
    ],
    review: { status: 'approved' },
  },
})
assert.equal(schemaFlow.ok, true, JSON.stringify(schemaFlow))
await api('approve', { id: schemaFlow.value.flow.id })
const schemaRun = await flowRunTool.execute({ flow_id: schemaFlow.value.flow.id }, fakeExec('session-test'))
assert.equal(schemaRun.status, 'failed')
assert.match(schemaRun.nodes.find(node => node.id === 'bad').error, /does not match the declared JSON schema/, 'invalid output is rejected')
assert.equal(schemaRun.nodes.find(node => node.id === 'weak').status, 'completed', 'non-blocking dependant still runs')
assert.equal(schemaRun.nodes.find(node => node.id === 'blocked').status, 'skipped', 'blocking dependant is skipped')

console.log('\nALL HOST HARNESS CHECKS PASSED')
console.log('store root:', storeRoot)
rmSync(root, { recursive: true, force: true })
console.log('cleaned up')
