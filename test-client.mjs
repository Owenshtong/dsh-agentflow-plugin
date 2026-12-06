/**
 * Render smoke test for the Agent Flow Studio browser half.
 *
 * The real React lives in the page's shared module table, so this harness
 * substitutes a tiny hook shim whose `useState` returns a scripted value per
 * hook-call index. That lets the real component render several editor states
 * (loading, empty, loaded, node selected, edge selected, connect mode, schema
 * error) in Node and catch render-time reference/type errors. Event handlers are
 * not exercised; effects are not run.
 *
 * Run: ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" test-client.mjs
 */
import assert from 'node:assert/strict'

/* --------------------------------------------------------------- shims -- */

let captured = null
let scenarios = []
let scenarioValues = []

const realCreateElement = (type, props, ...children) => {
  const flat = []
  for (const child of children) {
    if (Array.isArray(child)) flat.push(...child)
    else flat.push(child)
  }
  return { type, props: props ?? {}, children: flat }
}

const React = {
  createElement: realCreateElement,
  useState(initial) {
    if (scenarioValues.length > 0) return [scenarioValues.shift(), () => {}]
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useRef(value) { return { current: value } },
  useEffect() {},
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
}

globalThis.window = {
  __ModuleLoader__: {
    load(options) { captured = options },
  },
  addEventListener() {},
  removeEventListener() {},
  localStorage: {
    getItem() { return null },
    setItem() {},
  },
}

const document = {
  baseURI: 'http://127.0.0.1:58834/',
  createElement() {
    return { dataset: {}, style: {}, textContent: '', remove() {} }
  },
  head: { appendChild() {} },
  querySelector() { return null },
}

const fakeRequire = (id) => {
  if (id === 'react') return React
  throw new Error(`unexpected require: ${id}`)
}

await import('./client.js')
assert.equal(captured?.id, '@local/agent-flow-studio', 'client bundle registers its factory id')
const moduleExports = captured.factory(fakeRequire)
assert.ok(typeof moduleExports.apply === 'function')

/* ------------------------------------------------------------ fake ctx -- */

const registrations = []
const uiWorkspace = {
  started: [],
  startSession(workspaceId, options) { this.started.push({ workspaceId, options }) },
}
const ctx = {
  get(name) {
    if (name === 'uiWorkspace') return uiWorkspace
    return undefined
  },
  effect(callback) { const dispose = callback(); return typeof dispose === 'function' ? dispose : () => {} },
  locale: {
    registered: null,
    register(ns, dictionaries) { this.registered = { ns, dictionaries }; return () => {} },
    bind(ns) {
      return (key) => {
        const dictionaries = this.registered?.dictionaries ?? {}
        const zh = dictionaries.zh ?? {}
        return zh[key] ?? dictionaries.en?.[key] ?? key
      }
    },
  },
  slots: {
    inject(name, callback) { const dispose = callback(); return typeof dispose === 'function' ? dispose : () => {} },
    register(options, component) {
      registrations.push({ options, component })
      return () => {}
    },
  },
}

moduleExports.apply(ctx)
assert.equal(ctx.locale.registered?.ns, 'agent-flow-studio')
assert.ok(ctx.locale.registered?.dictionaries.en?.title, 'en dictionary registered')

const mainRegistration = registrations.find(entry => entry.options.name === 'main')
const sidebarRegistration = registrations.find(entry => entry.options.name === 'sidebar.panellist')
assert.ok(mainRegistration, 'main panel registered')
assert.ok(sidebarRegistration, 'sidebar entry registered')
assert.equal(mainRegistration.options.key, 'agent-flow-studio')
assert.equal(sidebarRegistration.options.id, 'agent-flow-studio')
assert.equal(typeof sidebarRegistration.options.label, 'function')

const StudioPage = mainRegistration.component
const SidebarIcon = sidebarRegistration.component
const tr = ctx.locale.bind('agent-flow-studio')

/* -------------------------------------------------------------- helpers -- */

function renderWith(states) {
  scenarioValues = [...states]
  const props = mainRegistration.options.inject()
  return StudioPage({ ...props, t: tr })
}

function walk(node, visit) {
  if (node === null || node === undefined || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

function collect(root, predicate) {
  const found = []
  walk(root, (node) => { if (predicate(node)) found.push(node) })
  return found
}

const flow = {
  schemaVersion: 1,
  id: 'demo-flow-ab12',
  name: '内容评审流水线',
  description: '并行调研，然后汇总写作。',
  concurrency: 3,
  agents: [
    {
      id: 'researcher-a', name: '研究员 A', readme: '# 研究员 A\n负责收集 A 方向的事实。',
      permissions: { mode: 'allow', tools: ['read', 'web_search'] },
      output: { format: 'markdown', schema: null }, position: { x: 100, y: 100 },
    },
    {
      id: 'writer', name: '写作者', readme: '# 写作者\n汇总上游内容。',
      permissions: { mode: 'all', tools: [] },
      output: { format: 'json', schema: { type: 'object', properties: { verdict: { type: 'string' } } } },
      position: { x: 200, y: 320 },
    },
  ],
  edges: [{ id: 'edge-1', from: 'researcher-a', to: 'writer', feed: 'summary' }],
}

const runs = [{ runId: 'run-1', status: 'completed', startedAt: '2026-12-05T10:00:00.000Z', durationMs: 1200, nodeCount: 2, okCount: 2, failedCount: 0 }]
const templates = [
  { schemaVersion: 1, id: 'researcher', name: '研究员', description: '只读调研', readme: '# 研究员\n调研', permissions: { mode: 'allow', tools: ['read', 'grep'] }, output: { format: 'markdown', schema: null } },
  { schemaVersion: 1, id: 'writer', name: '写作者', description: '整合成文', readme: '# 写作者\n写作', permissions: { mode: 'allow', tools: ['read'] }, output: { format: 'json', schema: { type: 'object', properties: {} } } },
]
const meta = { root: '/Users/x/.dsh/agent-flows', schemaVersion: 1, tools: [{ name: 'bash', description: 'run commands' }, { name: 'read', description: 'read files' }] }
const toolRow = { id: 'bash', name: 'bash', description: 'run commands' }

/** The fixed useState call order of StudioPage; explicit nulls stay null. */
function states(overrides = {}) {
  const pick = (key, fallback) => (Object.hasOwn(overrides, key) ? overrides[key] : fallback)
  return [
    pick('meta', meta),
    pick('flows', [{ id: flow.id, name: flow.name, agentCount: 2, edgeCount: 1, updatedAt: '2026-12-05T10:00:00.000Z', runCount: 1 }]),
    pick('draft', flow),
    pick('dirty', false),
    '',
    pick('status', { kind: '', text: '' }),
    pick('selectedNodeId', null),
    pick('selectedEdgeId', null),
    pick('connectMode', false),
    pick('connectFrom', null),
    pick('runs', runs),
    pick('directory', '/Users/x/.dsh/agent-flows/demo-flow-ab12'),
    pick('readmePaths', { 'researcher-a': '/Users/x/.dsh/agent-flows/demo-flow-ab12/agents/researcher-a/README.md' }),
    '',
    pick('schemaText', ''),
    pick('schemaIssue', null),
    false,
    pick('confirmDeleteNode', null),
    pick('restorable', null),
    pick('loadError', ''),
    pick('loading', false),
    pick('view', 'flow'),
    pick('templates', templates),
    pick('selectedTemplateId', null),
    pick('templateDraft', null),
    pick('confirmDeleteTemplate', false),
    pick('templateSchemaText', ''),
    pick('toolTip', null),
  ]
}

/* --------------------------------------------------------------- render -- */

// Loading state renders one hint only.
{
  const tree = renderWith(states({ loading: true }))
  const text = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').includes('afs-empty'))
  assert.ok(text.length >= 1, 'loading state renders the empty shell')
}

// Empty state: no flow selected.
{
  const tree = renderWith(states({ draft: null, flows: [] }))
  assert.ok(collect(tree, node => node.type === 'div' && String(node.props.className ?? '').includes('afs-empty')).length >= 1, 'empty state renders')
  const buttons = collect(tree, node => node.type === 'button')
  assert.ok(buttons.length >= 1, 'empty state keeps the new-flow action')
}

// Host unreachable: a distinct error state with Retry, not an empty "no flows" page.
{
  const tree = renderWith(states({ loadError: 'Cannot reach the Host' }))
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('loadErrorTitle')), 'load-error title renders')
  assert.ok(text.includes('Cannot reach the Host'), 'load-error detail renders')
  const buttons = collect(tree, node => node.type === 'button')
  assert.ok(buttons.some(button => button.children[0] === tr('retry')), 'retry action renders')
}

// A recovered draft offers Restore / Discard.
{
  const tree = renderWith(states({ restorable: { at: Date.now(), flow } }))
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('restoreTitle')), 'restore banner title renders')
  const buttons = collect(tree, node => node.type === 'button')
  assert.ok(buttons.some(button => button.children[0] === tr('restore')), 'restore action renders')
  assert.ok(buttons.some(button => button.children[0] === tr('discardDraft')), 'discard action renders')
}

// Loaded flow, nothing selected: canvas cards, edges, flow settings, run list.
{
  const tree = renderWith(states())
  const cards = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').split(' ').includes('afs-node'))
  assert.equal(cards.length, 2, `two node cards, got ${cards.length}`)
  const labels = collect(tree, node => node.type === 'text' && node.props.className?.includes('afs-edge-label'))
  assert.equal(labels.length, 1, 'one edge label')
  assert.equal(labels[0].children[0], tr('feedSummary'), 'edge label states the feed mode')
  const inspectorText = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') inspectorText.push(node.children[0]) })
  assert.ok(inspectorText.includes(tr('flowSettings')), 'flow settings inspector')
  assert.ok(inspectorText.includes(tr('runs')), 'recent runs section')
  const nameInputs = collect(tree, node => node.type === 'input' && node.props.value === '内容评审流水线')
  assert.equal(nameInputs.length, 1, 'flow name input renders the flow name')
  const textareas = collect(tree, node => node.type === 'textarea')
  assert.equal(textareas.length, 2, 'flow description + task brief textareas')
}

// Node selected: inspector shows README, permissions, output format, incoming feed.
{
  const tree = renderWith(states({ selectedNodeId: 'researcher-a' }))
  const textareas = collect(tree, node => node.type === 'textarea')
  assert.equal(textareas.length, 1, 'node inspector shows the README textarea')
  assert.ok(textareas[0].props.value.includes('研究员 A'), 'README textarea holds the node README')
  const checkboxes = collect(tree, node => node.type === 'input' && node.props.type === 'checkbox')
  assert.ok(checkboxes.length >= 1, 'permission tool checkboxes render')
  const selected = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').split(' ').includes('afs-node') && String(node.props.className ?? '').includes('selected'))
  assert.equal(selected.length, 1, 'selected card is highlighted')
}

// A node with an incoming connection shows one feed select per upstream agent.
{
  const tree = renderWith(states({ selectedNodeId: 'writer' }))
  const selects = collect(tree, node => node.type === 'select')
  const feedSelects = selects.filter(select => (select.children ?? []).some(child => child?.props?.value === 'structured'))
  assert.equal(feedSelects.length, 1, 'incoming connection feed select renders')
  const feedText = []
  walk(feedSelects[0], node => { if (typeof node.children[0] === 'string') feedText.push(node.children[0]) })
  assert.ok(feedText.includes(tr('feedSummary')), 'feed select reflects the saved mode')
}

// JSON node selected: schema textarea with its schema, no schema error.
{
  const tree = renderWith(states({ selectedNodeId: 'writer', schemaText: '{"type":"object"}' }))
  const textareas = collect(tree, node => node.type === 'textarea')
  assert.equal(textareas.length, 2, 'README + schema textareas')
  assert.equal(textareas[1].props.value, '{"type":"object"}')
}

// Schema error blocks Save and Run.
{
  const tree = renderWith(states({ selectedNodeId: 'writer', dirty: true, schemaIssue: { agentId: 'writer', message: 'bad schema' } }))
  const buttons = collect(tree, node => node.type === 'button')
  const save = buttons.find(button => button.children[0] === tr('save'))
  const run = buttons.find(button => button.children[0] === tr('run'))
  assert.equal(save.props.disabled, true, 'Save disabled while the schema is invalid')
  assert.equal(run.props.disabled, true, 'Run disabled while the schema is invalid')
}
{
  const tree = renderWith(states({ dirty: true }))
  const buttons = collect(tree, node => node.type === 'button')
  const save = buttons.find(button => button.children[0] === tr('save'))
  assert.equal(save.props.disabled, false, 'Save enabled with unsaved changes')
}

// Edge selected: connection inspector with a feed select and delete action.
{
  const tree = renderWith(states({ selectedEdgeId: 'edge-1' }))
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('edgeSettings')), 'connection inspector')
  assert.ok(text.includes(tr('deleteEdge')), 'delete connection action')
}

// Connect mode: banner + hint.
{
  const tree = renderWith(states({ connectMode: true }))
  const banners = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').includes('afs-banner'))
  assert.equal(banners.length, 1, 'connect banner renders')
}

// Sidebar icon renders an svg at both requested sizes.
{
  const icon = SidebarIcon({ size: 18, active: true })
  assert.equal(typeof icon.type, 'function', 'sidebar icon renders the flow mark component')
  // Render the mark itself and check the requested edge.
  const svg = icon.type({ size: 18 })
  assert.equal(svg.type, 'svg')
  assert.equal(svg.props.width, 18)
}

// Run starts a chat session with a flow_run prompt.
{
  const tree = renderWith(states())
  // The run action is a handler on the toolbar button; call it directly.
  const buttons = collect(tree, node => node.type === 'button')
  const run = buttons.find(button => button.children[0] === tr('run'))
  assert.ok(run, 'run button exists')
  run.props.onClick()
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(uiWorkspace.started.length, 1, 'run opens one chat session')
  const options = uiWorkspace.started[0].options
  assert.match(options.prompt, /flow_run/)
  assert.match(options.prompt, /demo-flow-ab12/)
  assert.equal(options.whenDraftExists, 'replace')
}

// Review gate: a draft flow shows the draft chip, an Approve button, and disables Run.
{
  const draftFlow = { ...flow, review: { status: 'draft' } }
  const tree = renderWith(states({ draft: draftFlow }))
  const buttons = collect(tree, node => node.type === 'button')
  const run = buttons.find(button => button.children[0] === tr('run'))
  const approve = buttons.find(button => button.children[0] === tr('approve'))
  assert.ok(run, 'run button exists')
  assert.equal(run.props.disabled, true, 'Run disabled for a draft flow')
  assert.ok(approve, 'Approve button rendered for a draft flow')
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('reviewDraft')), 'draft review chip rendered')
}
{
  const approvedFlow = { ...flow, review: { status: 'approved' } }
  const tree = renderWith(states({ draft: approvedFlow }))
  const buttons = collect(tree, node => node.type === 'button')
  const run = buttons.find(button => button.children[0] === tr('run'))
  assert.equal(run.props.disabled, false, 'Run enabled for an approved flow')
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('reviewApproved')), 'approved review chip rendered')
}

// Templates tab: gallery renders one card per template; the inspector edits a selected one.
{
  const tree = renderWith(states({ view: 'templates', templateDraft: templates[0], selectedTemplateId: 'researcher' }))
  const cards = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').split(' ').includes('afs-template-card'))
  assert.equal(cards.length, templates.length, 'one template card per template')
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes('研究员'), 'template card shows the name')
  const textareas = collect(tree, node => node.type === 'textarea')
  assert.ok(textareas.length >= 2, 'template inspector renders description + README editors')
  assert.ok(textareas.some(node => node.props.value === '# 研究员\n调研'), 'README editor holds template README')
}

// Capability permissions: preset buttons + capability checkboxes replace the raw tool list.
{
  const capabilityFlow = {
    ...flow,
    agents: [
      { ...flow.agents[0], permissions: { mode: 'capability', tools: [], capabilities: ['read'] } },
      flow.agents[1],
    ],
  }
  const tree = renderWith(states({ draft: capabilityFlow, selectedNodeId: 'researcher-a' }))
  const text = []
  walk(tree, (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes(tr('presetReadonly')), 'capability presets render')
  assert.ok(text.includes(tr('capabilityRead')), 'capability row renders')
  assert.ok(text.includes(tr('capabilityWrite')), 'write capability row renders')
  const capabilityRows = collect(tree, node => node.type === 'label' && String(node.props.className ?? '').split(' ').includes('afs-cap-row'))
  assert.equal(capabilityRows.length, 7, 'one row per capability')
  const checkedCaps = collect(tree, node => node.type === 'input' && node.props.type === 'checkbox' && node.props.checked === true)
  assert.equal(checkedCaps.length, 1, 'only selected capabilities are checked')
  const nodeCard = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').split(' ').includes('afs-node'))[0]
  const badges = []
  walk(nodeCard, (node) => { if (node.type === 'span' && String(node.props.className ?? '').includes('afs-badge') && typeof node.children[0] === 'string') badges.push(node.children[0]) })
  assert.ok(badges.some(badge => badge.includes(tr('capabilitiesCount'))), 'node card shows capability count')
}

// Tool tooltip: hovering a tool row sets state; the fixed tooltip renders name + description.
{
  const tree = renderWith(states({
    selectedNodeId: 'researcher-a',
    toolTip: { name: 'bash', description: 'Execute a bash command', left: 240, top: 120 },
  }))
  const tooltip = collect(tree, node => node.type === 'div' && String(node.props.className ?? '').split(' ').includes('afs-tooltip'))
  assert.equal(tooltip.length, 1, 'tooltip element renders when hovering')
  const text = []
  walk(tooltip[0], (node) => { if (typeof node.children[0] === 'string') text.push(node.children[0]) })
  assert.ok(text.includes('bash'), 'tooltip shows the tool name')
  assert.ok(text.includes('Execute a bash command'), 'tooltip shows the tool description')

  const rows = collect(tree, node => node.type === 'label' && String(node.props.className ?? '').split(' ').includes('afs-tool-row'))
  assert.ok(rows.length > 0, 'tool rows exist')
  assert.equal(typeof rows[0].props.onPointerEnter, 'function', 'tool row opens a tooltip on hover')
}

console.log('ALL CLIENT RENDER SMOKE CHECKS PASSED')
