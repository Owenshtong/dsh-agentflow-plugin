/**
 * Agent Flow Studio — Host half.
 *
 * Owns three things:
 *
 * 1. The flow store under `$DSH_HOME/agent-flows` (or `config.root`): one
 *    directory per flow holding `flow.json`, one README.md per agent, a flow
 *    README, and run output directories. The browser IDE edits this store over
 *    a small same-origin HTTP surface fenced by `ctx.connection.requestRejection`.
 * 2. The model-facing tools `flow_list` and `flow_run`. `flow_run` executes a
 *    saved flow as a DAG of subagents: independent nodes run in parallel,
 *    dependent nodes wait for every upstream node, and each connection decides
 *    what upstream text reaches the downstream prompt (`full`, `summary`,
 *    `structured`, `none`).
 * 3. Per-node tool permissions: a node's allow/deny list is installed with
 *    `agent.ctx.tools.restrict()` on the exact child agent before it processes
 *    its first prompt, matched through the reserved child session id.
 *
 * The plugin deliberately imports nothing from `@deepseek-ai/*`: a
 * profile-installed bundle resolves Node built-ins only, so every DSH API used
 * here is reached through `ctx` and plain data shapes.
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { randomUUID } from 'node:crypto'

export const name = 'agent-flow-studio'
export const inject = ['tools', 'subagents', 'webServer', 'connection']

const NS = 'agent-flow-studio'
const API_PREFIX = '/agent-flow-studio/api'
const API_BODY_LIMIT = 4 * 1024 * 1024
const FLOW_FILE = 'flow.json'
const FLOW_SCHEMA_VERSION = 1
const FLOW_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
const AGENT_ID_RE = /^[a-z][a-z0-9-]{0,31}$/
const FEED_MODES = new Set(['full', 'summary', 'structured', 'none'])
const OUTPUT_FORMATS = new Set(['text', 'markdown', 'json'])
const FULL_FEED_CHARS = 12000
const SUMMARY_FEED_CHARS = 1200
const README_MAX_CHARS = 100000
const MAX_AGENTS = 64
const MAX_EDGES = 256
const RUN_LIST_LIMIT = 10
const LIST_TOOL = 'flow_list'
const RUN_TOOL = 'flow_run'
const TEMPLATES_TOOL = 'flow_templates'
const DESIGN_TOOL = 'flow_design'
const TEMPLATES_DIR = '.templates'
const TEMPLATE_ID_RE = /^[a-z][a-z0-9-]{0,63}$/
const BRIEF_MAX_CHARS = 20000
const REVIEW_DRAFT = 'draft'
const REVIEW_APPROVED = 'approved'

/**
 * Capability groups name the kind of work an agent may do, instead of listing
 * raw tool names. The editor exposes them as checkboxes (read-only, write,
 * execute, network, delegate, plan, present); runtime enforcement expands a
 * group to the concrete tools it gates.
 */
const CAPABILITIES = ['read', 'write', 'execute', 'network', 'delegate', 'plan', 'present']
const CAPABILITY_TOOLS = {
  read: ['read', 'glob', 'grep', 'read_image'],
  write: ['write', 'edit', 'apply_patch'],
  execute: ['bash', 'pwsh'],
  network: ['web_search', 'web_fetch'],
  delegate: [
    'subagent', 'subagent_fork', 'send_message', 'list_agents', 'wait_agent', 'list_subagent_models',
    'team_task_create', 'team_task_get', 'team_task_list', 'team_task_update',
  ],
  plan: ['todo_write', 'get_goal', 'update_goal', 'schedule_create', 'schedule_list', 'schedule_view', 'schedule_edit'],
  present: ['present'],
}
const CAPABILITY_LABELS = {
  read: 'read files and search',
  write: 'write or edit files',
  execute: 'run shell commands',
  network: 'search or fetch the web',
  delegate: 'delegate to subagents and use the Team task board',
  plan: 'todos, goals, schedules',
  present: 'deliver workspace files',
}

/** A failure with a stable code the browser reports and the model can read. */
class FlowError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'FlowError'
    this.code = code
  }
}

/* ------------------------------------------------------------------ config -- */

function resolveRoot(config) {
  const raw = config !== null && typeof config === 'object' ? config.root : undefined
  if (typeof raw === 'string' && raw.trim() !== '') {
    let expanded = raw.trim()
    if (expanded === '~') expanded = homedir()
    else if (expanded.startsWith('~/')) expanded = join(homedir(), expanded.slice(2))
    return isAbsolute(expanded) ? expanded : resolve(expanded)
  }
  const home = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
  return join(home, 'agent-flows')
}

function ensureRoot(root) {
  mkdirSync(root, { recursive: true })
  mkdirSync(join(root, '.trash'), { recursive: true })
}

const RUN_FOLDER_NAME = '.agent-flow-runs'
const DEFAULT_MAX_RUN_FOLDERS = 8

/** DSH home directory, used to locate persisted Session directories. */
function dshHomeDir() {
  return typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME !== ''
    ? process.env.DSH_HOME
    : join(homedir(), '.dsh')
}

/** Folder name for one run: `<flow-slug>-YYYYMMDD-HHmmss`. */
function runFolderName(flow) {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  return `${flow.id}-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
}

/** Display title for a run workspace: `<project> / <flow> / MM-DD HH:mm`. */
function runWorkspaceTitle(flow, projectCwd) {
  const now = new Date()
  const project = basename(projectCwd)
  const pad = value => String(value).padStart(2, '0')
  const stamp = `${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
  const flowName = flow.name.length > 24 ? `${flow.name.slice(0, 23)}…` : flow.name
  return `${project} / ${flowName} / ${stamp}`
}

/** Whether one persisted Session directory still exists under DSH_HOME/sessions. */
function persistedSessionExists(sessionId) {
  const sessionsRoot = join(dshHomeDir(), 'sessions')
  if (!existsSync(sessionsRoot)) return false
  try {
    for (const workspaceDir of readdirSync(sessionsRoot, { withFileTypes: true })) {
      if (!workspaceDir.isDirectory()) continue
      if (existsSync(join(sessionsRoot, workspaceDir.name, sessionId))) return true
    }
  } catch {
    return true
  }
  return false
}

/** Delete one persisted Session directory (never a live Session). */
function deletePersistedSession(sessionId) {
  const sessionsRoot = join(dshHomeDir(), 'sessions')
  if (!existsSync(sessionsRoot)) return false
  for (const workspaceDir of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!workspaceDir.isDirectory()) continue
    const candidate = join(sessionsRoot, workspaceDir.name, sessionId)
    if (existsSync(candidate)) {
      try {
        rmSync(candidate, { recursive: true, force: true })
        return true
      } catch {
        return false
      }
    }
  }
  return false
}

/**
 * Prune old per-run workspaces of one project. Runs whose Sessions are still
 * live are skipped: deleting a live Session's log would corrupt the host state,
 * so they are pruned on a later run instead.
 */
async function pruneRunWorkspaces(ctx, projectCwd, keep) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.list !== 'function' || typeof registry.delete !== 'function') return
  const prefix = `${projectCwd}/${RUN_FOLDER_NAME}/`
  let runs = []
  try {
    runs = registry.list()
      .filter(workspace => typeof workspace.path === 'string' && workspace.path.startsWith(prefix))
      .sort((left, right) => String(left.createdAt).localeCompare(String(right.createdAt)))
  } catch {
    return
  }
  const agents = ctx.get('agents')
  const excess = runs.slice(0, Math.max(0, runs.length - keep))
  for (const workspace of excess) {
    const live = workspace.sessionIds.some(id => agents?.get?.(id) !== undefined)
    if (live) continue
    for (const sessionId of workspace.sessionIds) deletePersistedSession(sessionId)
    try {
      await registry.delete(workspace.id)
    } catch {
      continue
    }
    try {
      rmSync(workspace.path, { recursive: true, force: true })
    } catch {
      // The folder is best-effort cleanup.
    }
  }
}

/**
 * Prepare the per-run workspace folder for independent node Sessions.
 *
 * The native sidebar nests one level, so a run cannot be a child of the project
 * folder. Instead the run gets a real project subfolder
 * (`<project>/.agent-flow-runs/<flow>-<stamp>`) registered as its own Workspace,
 * titled `<project> / <flow> / <time>` and ordered immediately after the project
 * folder. Visually it reads like a nested subfolder and contains exactly this
 * run's agent Sessions.
 * @returns `{ workspaceId, runDir }`; workspaceId is undefined without a registry.
 */
async function prepareRunWorkspace(ctx, config, flow, projectCwd, logger) {
  const runRoot = join(projectCwd, RUN_FOLDER_NAME)
  const runDir = join(runRoot, runFolderName(flow))
  try {
    mkdirSync(runDir, { recursive: true })
    const ignoreFile = join(runRoot, '.gitignore')
    if (!existsSync(ignoreFile)) {
      writeFileSync(ignoreFile, '*\n!.gitignore\n', 'utf8')
    }
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: could not create the run folder: ${error instanceof Error ? error.message : String(error)}`)
    return { workspaceId: undefined, runDir }
  }
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.create !== 'function') {
    return { workspaceId: undefined, runDir }
  }
  let workspace
  try {
    workspace = await registry.create(runDir, runWorkspaceTitle(flow, projectCwd))
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: could not register the run workspace: ${error instanceof Error ? error.message : String(error)}`)
    return { workspaceId: undefined, runDir }
  }
  // Put the run folder directly below the project work folder.
  try {
    const workspaces = registry.list()
    const projectIndex = workspaces.findIndex(candidate => candidate.path === projectCwd)
    if (typeof registry.insertBefore === 'function' && projectIndex >= 0) {
      const next = workspaces[projectIndex + 1]
      await registry.insertBefore(workspace.id, next === undefined ? undefined : next.id)
    }
  } catch {
    // Ordering is cosmetic; the workspace still exists.
  }
  const keep = clampInt(config?.maxRunFolders, 1, 64, DEFAULT_MAX_RUN_FOLDERS)
  try {
    await pruneRunWorkspaces(ctx, projectCwd, keep)
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: pruning old run workspaces failed: ${error instanceof Error ? error.message : String(error)}`)
  }
  return { workspaceId: workspace.id, runDir }
}

/**
 * Remove per-run workspace folders that no longer hold any Session (for example
 * after they were deleted outside the editor). Empty run groups are pure
 * sidebar clutter; deleting them through the Workspace registry also persists.
 */
async function cleanupEmptyRunWorkspaces(ctx, logger) {
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined || typeof registry.list !== 'function' || typeof registry.delete !== 'function') return
  let workspaces
  try {
    workspaces = registry.list()
  } catch {
    return
  }
  const agents = ctx.get('agents')
  for (const workspace of workspaces) {
    if (typeof workspace.path !== 'string' || !workspace.path.includes(`${RUN_FOLDER_NAME}/`)) continue
    const sessionIds = Array.isArray(workspace.sessionIds) ? workspace.sessionIds : []
    const live = sessionIds.some(id => agents?.get?.(id) !== undefined)
    const persisted = !live && sessionIds.some(id => persistedSessionExists(id))
    if (live || persisted) continue
    try {
      await registry.delete(workspace.id)
    } catch {
      continue
    }
    try {
      rmSync(workspace.path, { recursive: true, force: true })
    } catch {
      // Best-effort folder cleanup.
    }
  }
}

/**
 * One-time cleanup of the earlier "dedicated single folder" layout: remove the
 * `Agent Flow 会话` workspace and its now-replaced Session logs.
 */
async function cleanupLegacyGroupWorkspace(ctx, config, logger) {
  const legacyPath = join(dshHomeDir(), 'agent-flow-sessions')
  const registry = ctx.get('workspaceRegistry')
  if (registry === undefined) return
  let workspace
  try {
    workspace = registry.list().find(candidate => candidate.path === legacyPath)
  } catch {
    return
  }
  if (workspace === undefined) {
    try {
      if (existsSync(legacyPath)) rmSync(legacyPath, { recursive: true, force: true })
    } catch {
      // Best-effort.
    }
    return
  }
  const agents = ctx.get('agents')
  if (workspace.sessionIds.some(sessionId => agents?.get?.(sessionId) !== undefined)) {
    // Still live in this process; clean up after the next restart.
    return
  }
  for (const sessionId of workspace.sessionIds) deletePersistedSession(sessionId)
  try {
    await registry.delete(workspace.id)
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: legacy workspace removal failed: ${error instanceof Error ? error.message : String(error)}`)
    return
  }
  try {
    rmSync(legacyPath, { recursive: true, force: true })
  } catch {
    // Best-effort.
  }
}

/* ------------------------------------------------------------------ values -- */

function textOf(value, max) {
  if (typeof value !== 'string') return ''
  return value.length > max ? value.slice(0, max) : value
}

function clampInt(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  const rounded = Math.round(number)
  return rounded < min ? min : rounded > max ? max : rounded
}

function clampNumber(value, min, max, fallback) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return fallback
  return number < min ? min : number > max ? max : number
}

function uniqueStrings(list, max) {
  const seen = new Set()
  const out = []
  if (!Array.isArray(list)) return out
  for (const entry of list) {
    if (typeof entry !== 'string') continue
    const value = entry.trim()
    if (value === '' || value.length > 80 || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= max) break
  }
  return out
}

function slugify(value) {
  const base = String(value ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return base === '' ? 'flow' : base
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

/* ------------------------------------------------------------------ schema -- */

const DEFAULT_JSON_SCHEMA = { type: 'object', properties: {}, additionalProperties: true }

function normalizePermissions(raw) {
  if (raw === null || typeof raw !== 'object') return { mode: 'all', tools: [], capabilities: [] }
  const mode = raw.mode === 'allow' || raw.mode === 'deny' || raw.mode === 'capability' ? raw.mode : 'all'
  const tools = uniqueStrings(raw.tools, 100)
  let capabilities = []
  if (Array.isArray(raw.capabilities)) {
    const seen = new Set()
    for (const entry of raw.capabilities) {
      if (typeof entry !== 'string' || !CAPABILITIES.includes(entry) || seen.has(entry)) continue
      seen.add(entry)
      capabilities.push(entry)
    }
  }
  // Capability mode with nothing selected would reject every tool by accident;
  // default to read-only, which is the safe minimum.
  if (mode === 'capability' && capabilities.length === 0) capabilities = ['read']
  return { mode, tools, capabilities }
}

function normalizeOutput(raw) {
  const format = raw !== null && typeof raw === 'object' && OUTPUT_FORMATS.has(raw.format) ? raw.format : 'markdown'
  if (format !== 'json') return { format, schema: null }
  let schema = DEFAULT_JSON_SCHEMA
  if (raw !== null && typeof raw === 'object' && raw.schema !== null && typeof raw.schema === 'object') {
    schema = cloneJson(raw.schema)
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema) || schema.type !== 'object') {
      throw new FlowError('invalid-flow', 'a JSON output format needs an object-rooted JSON schema (type: "object")')
    }
  }
  return { format, schema }
}

function normalizeAgent(raw, index, problems) {
  const source = raw !== null && typeof raw === 'object' ? raw : {}
  let id = typeof source.id === 'string' && AGENT_ID_RE.test(source.id) ? source.id : ''
  if (id === '') {
    id = `agent-${index + 1}`
  }
  const name = textOf(source.name, 80).trim() || id
  let output
  try {
    output = normalizeOutput(source.output)
  } catch (error) {
    problems.push(error.message)
    output = { format: 'markdown', schema: null }
  }
  const positionSource = source.position !== null && typeof source.position === 'object' ? source.position : {}
  return {
    id,
    name,
    readme: textOf(source.readme, README_MAX_CHARS),
    permissions: normalizePermissions(source.permissions),
    output,
    ...(typeof source.template === 'string' && TEMPLATE_ID_RE.test(source.template) ? { template: source.template } : {}),
    position: {
      x: clampNumber(positionSource.x, 0, 20000, 120 + (index % 4) * 260),
      y: clampNumber(positionSource.y, 0, 20000, 120 + Math.floor(index / 4) * 180),
    },
  }
}

function normalizeEdges(raw, agentIds) {
  const edges = []
  if (!Array.isArray(raw)) return edges
  const seen = new Set()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const from = typeof entry.from === 'string' ? entry.from : ''
    const to = typeof entry.to === 'string' ? entry.to : ''
    if (!agentIds.has(from) || !agentIds.has(to) || from === to) continue
    const key = `${from}->${to}`
    if (seen.has(key)) continue
    seen.add(key)
    const feed = FEED_MODES.has(entry.feed) ? entry.feed : 'full'
    // `wait: false` makes the connection non-blocking: the downstream node may
    // start without this upstream's output. Missing means the classic DAG
    // barrier (wait for every upstream).
    const wait = entry.wait !== false
    const id = typeof entry.id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.id) ? entry.id : `edge-${edges.length + 1}`
    edges.push({ id, from, to, feed, wait })
    if (edges.length >= MAX_EDGES) break
  }
  return edges
}

function findCycle(agents, edges) {
  const remaining = new Map(agents.map(agent => [agent.id, 0]))
  const next = new Map(agents.map(agent => [agent.id, []]))
  for (const edge of edges) {
    remaining.set(edge.to, remaining.get(edge.to) + 1)
    next.get(edge.from).push(edge.to)
  }
  const queue = agents.filter(agent => remaining.get(agent.id) === 0).map(agent => agent.id)
  let visited = 0
  while (queue.length > 0) {
    const id = queue.shift()
    visited += 1
    for (const to of next.get(id)) {
      const left = remaining.get(to) - 1
      remaining.set(to, left)
      if (left === 0) queue.push(to)
    }
  }
  return visited === agents.length ? undefined : agents.filter(agent => remaining.get(agent.id) > 0).map(agent => agent.id)
}

/** Extra filesystem folders every node may use: absolute paths with read/write mode. */
function normalizeExtraFolders(raw) {
  const folders = []
  if (!Array.isArray(raw)) return folders
  const seen = new Set()
  for (const entry of raw) {
    if (entry === null || typeof entry !== 'object') continue
    const path = typeof entry.path === 'string' ? entry.path.trim() : ''
    if (path === '' || !isAbsolute(path) || seen.has(path)) continue
    seen.add(path)
    folders.push({ path, mode: entry.mode === 'write' ? 'write' : 'read' })
    if (folders.length >= 20) break
  }
  return folders
}

function normalizeFlow(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FlowError('invalid-flow', 'flow must be a JSON object')
  }
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!FLOW_ID_RE.test(id)) {
    throw new FlowError('invalid-id', `invalid flow id "${String(raw.id)}": use lower-case letters, digits and dashes`)
  }
  if (!Array.isArray(raw.agents) || raw.agents.length === 0) {
    throw new FlowError('invalid-flow', 'a flow needs at least one agent')
  }
  if (raw.agents.length > MAX_AGENTS) {
    throw new FlowError('invalid-flow', `a flow can hold at most ${MAX_AGENTS} agents`)
  }
  const problems = []
  const agents = raw.agents.map((agent, index) => normalizeAgent(agent, index, problems))
  const ids = new Set()
  for (const agent of agents) {
    if (ids.has(agent.id)) problems.push(`duplicate agent id "${agent.id}"`)
    ids.add(agent.id)
  }
  if (problems.length > 0) throw new FlowError('invalid-flow', problems.join('; '))
  const extraFolders = normalizeExtraFolders(raw.extraFolders)
  const edges = normalizeEdges(raw.edges, ids)
  const cycle = findCycle(agents, edges)
  if (cycle !== undefined) {
    throw new FlowError('invalid-flow', `the flow has a cycle through: ${cycle.join(', ')}`)
  }
  const review = raw.review !== null && typeof raw.review === 'object' && raw.review.status === REVIEW_DRAFT
    ? { status: REVIEW_DRAFT }
    : { status: REVIEW_APPROVED }
  return {
    schemaVersion: FLOW_SCHEMA_VERSION,
    id,
    name: textOf(raw.name, 120).trim() || 'Untitled flow',
    description: textOf(raw.description, 4000),
    brief: textOf(raw.brief, BRIEF_MAX_CHARS),
    // "session" runs each node as its own top-level Session that may delegate;
    // "subagent" runs it as a child of the calling session (one-shot worker).
    execution: raw.execution === 'subagent' ? 'subagent' : 'session',
    concurrency: clampInt(raw.concurrency, 1, 8, 4),
    agents,
    edges,
    // Folders outside the project that every node of this flow may use.
    extraFolders,
    review,
  }
}

/* -------------------------------------------------------------- flow store -- */

function flowDir(root, id) {
  if (!FLOW_ID_RE.test(id)) throw new FlowError('invalid-id', `invalid flow id "${String(id)}"`)
  const dir = join(root, id)
  if (!dir.startsWith(`${root}/`) && dir !== root) throw new FlowError('invalid-id', 'flow path escapes the store')
  return dir
}

function writeFileAtomic(file, content) {
  const dir = dirname(file)
  mkdirSync(dir, { recursive: true })
  const temp = join(dir, `.tmp-${process.pid}-${randomUUID()}`)
  writeFileSync(temp, content, 'utf8')
  renameSync(temp, file)
}

function readFlowFile(root, id) {
  if (!FLOW_ID_RE.test(id)) throw new FlowError('invalid-id', `invalid flow id "${String(id)}"`)
  const dir = flowDir(root, id)
  const file = join(dir, FLOW_FILE)
  if (!existsSync(file)) throw new FlowError('not-found', `flow "${id}" was not found in ${root}`)
  let parsed
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'))
  } catch (error) {
    throw new FlowError('invalid-flow', `flow.json of "${id}" is not valid JSON: ${error.message}`)
  }
  return { flow: normalizeFlow({ ...parsed, id }), dir }
}

function readmePath(dir, agentId) {
  return join(dir, 'agents', agentId, 'README.md')
}

function defaultReadme(agent) {
  return `# ${agent.name}\n\n<!-- Agent Flow Studio uses this README as the role instructions of this agent when the\nflow runs. Describe the role, the task boundaries, and what a good deliverable looks like. -->\n`
}

function readmeOf(agent) {
  return agent.readme.trim() === '' ? defaultReadme(agent) : agent.readme
}

function renderFlowReadme(flow) {
  const rows = flow.agents.map((agent) => {
    const inputs = flow.edges.filter(edge => edge.to === agent.id).map(edge => edge.from)
    const from = inputs.length === 0 ? 'no upstream agent (starts in parallel)' : `after ${inputs.join(', ')}`
    return `- [${agent.name}](agents/${agent.id}/README.md) — \`${agent.id}\`, ${from}, output: ${agent.output.format}`
  })
  return [
    `# ${flow.name}`,
    '',
    flow.description.trim() === '' ? '_(no description yet)_' : flow.description,
    flow.brief.trim() === '' ? '' : '',
    flow.brief.trim() === '' ? '' : '## Task brief',
    flow.brief.trim() === '' ? '' : flow.brief,
    '',
    `Review: **${flow.review.status}**`,
    `Execution: **${flow.execution}** (${flow.execution === 'session' ? 'each node is an independent Session that may delegate' : 'each node is a one-shot subagent of the calling Session'})`,
    '',
    '## Agents',
    '',
    ...rows,
    '',
    '## Connections',
    '',
    flow.edges.length === 0
      ? '_(no connections yet; every agent runs in parallel)_'
      : flow.edges.map(edge => `- ${edge.from} → ${edge.to} (feed: ${edge.feed})`).join('\n'),
    '',
    '## Run',
    '',
    'In DeepSeek Harness, ask the agent to run this flow, or press Run in Agent Flow Studio.',
    `Flow id: \`${flow.id}\``,
    '',
  ].join('\n')
}

function writeFlow(root, rawFlow, options = {}) {
  const flow = normalizeFlow(rawFlow)
  // Content writes always need a fresh review. Only the explicit approve
  // operation may publish an approved revision.
  flow.review = options.approve === true ? { status: REVIEW_APPROVED } : { status: REVIEW_DRAFT }
  const dir = flowDir(root, flow.id)
  mkdirSync(join(dir, 'agents'), { recursive: true })
  writeFileAtomic(join(dir, FLOW_FILE), `${JSON.stringify(flow, null, 2)}\n`)
  const readmePaths = {}
  for (const agent of flow.agents) {
    const file = readmePath(dir, agent.id)
    writeFileAtomic(file, readmeOf(agent))
    readmePaths[agent.id] = file
  }
  writeFileAtomic(join(dir, 'README.md'), renderFlowReadme(flow))
  return { flow, dir, readmePaths }
}

function listRuns(dir) {
  const runsDir = join(dir, 'runs')
  if (!existsSync(runsDir)) return []
  const rows = []
  let entries
  try {
    entries = readdirSync(runsDir, { withFileTypes: true })
  } catch {
    return []
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const runFile = join(runsDir, entry.name, 'run.json')
    if (!existsSync(runFile)) continue
    try {
      const parsed = JSON.parse(readFileSync(runFile, 'utf8'))
      if (parsed === null || typeof parsed !== 'object') continue
      rows.push({
        runId: typeof parsed.runId === 'string' ? parsed.runId : entry.name,
        status: typeof parsed.status === 'string' ? parsed.status : 'unknown',
        startedAt: typeof parsed.startedAt === 'string' ? parsed.startedAt : '',
        finishedAt: typeof parsed.finishedAt === 'string' ? parsed.finishedAt : '',
        durationMs: typeof parsed.durationMs === 'number' ? parsed.durationMs : 0,
        nodeCount: typeof parsed.nodeCount === 'number' ? parsed.nodeCount : 0,
        okCount: typeof parsed.okCount === 'number' ? parsed.okCount : 0,
        failedCount: typeof parsed.failedCount === 'number' ? parsed.failedCount : 0,
      })
    } catch {
      // A half-written or hand-edited run record is skipped rather than failing the list.
    }
  }
  rows.sort((left, right) => (left.startedAt < right.startedAt ? 1 : -1))
  return rows.slice(0, RUN_LIST_LIMIT)
}

function listFlows(root) {
  const rows = []
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return rows
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const file = join(root, entry.name, FLOW_FILE)
    if (!existsSync(file)) continue
    try {
      const flow = normalizeFlow({ ...JSON.parse(readFileSync(file, 'utf8')), id: entry.name })
      const updatedAt = statSync(file).mtime.toISOString()
      rows.push({
        id: flow.id,
        name: flow.name,
        description: flow.description,
        agentCount: flow.agents.length,
        edgeCount: flow.edges.length,
        updatedAt,
        runCount: listRuns(join(root, entry.name)).length,
        review: flow.review.status,
        dir: join(root, entry.name),
      })
    } catch {
      // A malformed flow stays out of the list; the editor can still recreate it.
    }
  }
  rows.sort((left, right) => (left.updatedAt < right.updatedAt ? 1 : -1))
  return rows
}

function createFlow(root, requestedName) {
  const name = textOf(requestedName, 120).trim() || 'New flow'
  let id
  for (;;) {
    id = `${slugify(name)}-${randomUUID().slice(0, 4)}`
    if (!existsSync(join(root, id))) break
  }
  const flow = normalizeFlow({
    id,
    name,
    description: '',
    brief: '',
    execution: 'session',
    concurrency: 4,
    agents: [{
      id: 'agent-1',
      name: 'Agent 1',
      readme: '',
      permissions: { mode: 'all', tools: [] },
      output: { format: 'markdown' },
      position: { x: 120, y: 120 },
    }],
    edges: [],
  })
  return writeFlow(root, flow)
}

function deleteFlow(root, id) {
  const dir = flowDir(root, id)
  if (!existsSync(dir)) throw new FlowError('not-found', `flow "${id}" was not found`)
  const trash = join(root, '.trash')
  mkdirSync(trash, { recursive: true })
  renameSync(dir, join(trash, `${id}-${Date.now()}`))
  return { id, deleted: true }
}

/* --------------------------------------------------------------- templates -- */

/**
 * An agent template is a reusable specialist: role README + tool permissions +
 * output format. Flows reference templates by id (`agent.template`) and may
 * override any part; the editor's template list is the design surface for them.
 */
function templatesDir(root) {
  return join(root, TEMPLATES_DIR)
}

function normalizeTemplate(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new FlowError('invalid-template', 'template must be an object')
  }
  const id = typeof raw.id === 'string' ? raw.id : ''
  if (!TEMPLATE_ID_RE.test(id)) {
    throw new FlowError('invalid-template', `invalid template id "${String(raw.id)}": use lower-case letters, digits and dashes`)
  }
  let output
  try {
    output = normalizeOutput(raw.output)
  } catch (error) {
    throw new FlowError('invalid-template', error.message)
  }
  return {
    schemaVersion: 1,
    id,
    name: textOf(raw.name, 80).trim() || id,
    description: textOf(raw.description, 600).trim(),
    readme: textOf(raw.readme, README_MAX_CHARS),
    permissions: normalizePermissions(raw.permissions),
    output,
  }
}

function templateFile(root, id) {
  if (!TEMPLATE_ID_RE.test(id)) throw new FlowError('invalid-template', `invalid template id "${String(id)}"`)
  return join(templatesDir(root), `${id}.json`)
}

function listTemplates(root) {
  const dir = templatesDir(root)
  const rows = []
  if (!existsSync(dir)) return rows
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return rows
  }
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name.startsWith('.')) continue
    try {
      const raw = JSON.parse(readFileSync(join(dir, entry.name), 'utf8'))
      rows.push(normalizeTemplate({ ...raw, id: entry.name.slice(0, -'.json'.length) }))
    } catch {
      // A malformed template stays out of the list and out of composition.
    }
  }
  rows.sort((left, right) => left.name.localeCompare(right.name))
  return rows
}

function saveTemplate(root, raw) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  let id = typeof input.id === 'string' ? input.id : ''
  if (id === '') {
    const base = slugify(input.name)
    id = `${base}-${randomUUID().slice(0, 4)}`
    while (existsSync(templateFileSafe(root, id))) id = `${base}-${randomUUID().slice(0, 4)}`
  }
  const template = normalizeTemplate({ ...input, id })
  writeFileAtomic(templateFile(root, template.id), `${JSON.stringify(template, null, 2)}\n`)
  return template
}

function templateFileSafe(root, id) {
  try {
    return templateFile(root, id)
  } catch {
    return join(templatesDir(root), '.invalid')
  }
}

function deleteTemplate(root, id) {
  const file = templateFile(root, id)
  if (!existsSync(file)) throw new FlowError('not-found', `template "${id}" was not found`)
  const trash = join(root, '.trash', 'templates')
  mkdirSync(trash, { recursive: true })
  renameSync(file, join(trash, `${id}-${Date.now()}.json`))
  return { id, deleted: true }
}

function starterTemplates() {
  const markdown = { format: 'markdown', schema: null }
  return [
    {
      id: 'researcher', name: '研究员', description: '只读调研：查事实、找依据、给来源，不写实现。',
      readme: '# 研究员\n\n你只做调研，不做实现。\n\n- 用 read / glob / grep / web_search / web_fetch 查找事实与依据。\n- 输出：结论清单，每条附来源（文件路径或 URL）。\n- 不确定的地方写明「不确定 + 需要什么信息」。\n- 不要修改任何文件。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read', 'network'] },
      output: markdown,
    },
    {
      id: 'analyst', name: '分析师', description: '拆解需求、给出结构、评估方案与取舍。',
      readme: '# 分析师\n\n你负责把任务拆成可执行的结构。\n\n- 读上下文（read / glob / grep），不猜测。\n- 输出：目标、约束、可选方案、推荐方案、风险与未决问题。\n- 不写代码，不改文件。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read'] },
      output: markdown,
    },
    {
      id: 'writer', name: '写作者', description: '把上游材料整合成文，面向读者交付。',
      readme: '# 写作者\n\n你会拿到上游结果，整合成一份完整交付物。\n\n- 不要复述上游原文，重新组织成读者能直接用的文本。\n- 保留关键事实与数字；缺依据的地方标注出来。\n- 直接输出成稿，不要只说「已完成」。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read'] },
      output: markdown,
    },
    {
      id: 'reviewer', name: '审校者', description: '挑错：事实、逻辑、遗漏、风险，输出问题清单。',
      readme: '# 审校者\n\n你是唱反调的人。\n\n- 逐条检查上游产出：事实错误、逻辑漏洞、遗漏、夸大、无法验证的断言。\n- 每条问题给出：位置、问题、修改建议。\n- 最后给结论：通过 / 需修改（列必要条件）。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read'] },
      output: markdown,
    },
    {
      id: 'implementer', name: '实现者', description: '写代码、改文件、跑命令，交付可运行改动。',
      readme: '# 实现者\n\n你负责落地代码改动。\n\n- 先读相关代码与约定，再动手。\n- 改动尽量小，遵守仓库现有风格与测试方式。\n- 完成后跑相关测试，报告：改了什么、怎么验证、还剩什么风险。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read', 'write', 'execute'] },
      output: markdown,
    },
    {
      id: 'tester', name: '测试者', description: '只读加验证：复现、跑测试、给缺陷报告。',
      readme: '# 测试者\n\n你负责验证，不负责修。\n\n- 用 bash 跑测试/复现问题，用 read/glob/grep 定位。\n- 输出：测试范围、结果、失败复现步骤、可疑点。\n- 不要修改源码；只写测试结论。\n',
      permissions: { mode: 'capability', tools: [], capabilities: ['read', 'execute'] },
      output: markdown,
    },
  ]
}

/**
 * Seed the starter specialists on first activation, and upgrade a starter whose
 * README is still byte-identical to the shipped one (the user never edited it) so
 * older allow-list seeds pick up the capability model. Edited templates are left
 * alone.
 */
function seedTemplates(root) {
  const existing = listTemplates(root)
  const byId = new Map(existing.map(template => [template.id, template]))
  for (const template of starterTemplates()) {
    const current = byId.get(template.id)
    try {
      if (current === undefined) {
        saveTemplate(root, template)
        continue
      }
      if (current.readme !== template.readme) continue
      if (current.permissions.mode === template.permissions.mode
        && JSON.stringify(current.permissions) === JSON.stringify(template.permissions)) continue
      saveTemplate(root, template)
    } catch {
      // A seed or migration failure must not block plugin activation.
    }
  }
}

/* --------------------------------------------------------------- tool list -- */

function listToolCatalog(ctx) {
  let definitions = []
  try {
    definitions = ctx.tools.definitions()
  } catch {
    return []
  }
  const rows = []
  for (const definition of definitions) {
    if (definition === null || typeof definition !== 'object' || typeof definition.name !== 'string') continue
    rows.push({
      name: definition.name,
      description: typeof definition.description === 'string' ? definition.description.slice(0, 240) : '',
    })
  }
  rows.sort((left, right) => left.name.localeCompare(right.name))
  return rows
}

/**
 * The tool catalog the editor offers for permissions.
 *
 * In the Web composition most tools are mounted by an agent preset on the
 * agent's own scope, so the global view is near-empty. A live Agent is a scope
 * key: `tools.schemas(agent)` returns exactly the tools that agent may call.
 * The newest live agent (normally the current chat session) is the sample the
 * editor shows; the global view is the fallback when no agent is live.
 * @param ctx - plugin context.
 * @returns tool rows plus which view produced them.
 */
function editorToolCatalog(ctx) {
  let agents = []
  try {
    agents = ctx.get('agents')?.list() ?? []
  } catch {
    agents = []
  }
  for (const agent of [...agents].reverse()) {
    try {
      const schemas = ctx.tools.schemas(agent)
      if (Array.isArray(schemas) && schemas.length > 0) {
        const rows = schemas.map(schema => ({
          name: schema.name,
          description: typeof schema.description === 'string' ? schema.description.slice(0, 240) : '',
        }))
        rows.sort((left, right) => left.name.localeCompare(right.name))
        return { tools: rows, source: 'agent' }
      }
    } catch {
      // A disposed or foreign agent scope falls through to the next candidate.
    }
  }
  return { tools: listToolCatalog(ctx), source: 'global' }
}

/* --------------------------------------------------------------- execution -- */

function flowLayers(flow) {
  const remaining = new Map(flow.agents.map(agent => [agent.id, 0]))
  const next = new Map(flow.agents.map(agent => [agent.id, []]))
  for (const edge of flow.edges) {
    remaining.set(edge.to, remaining.get(edge.to) + 1)
    next.get(edge.from).push(edge.to)
  }
  const agentById = new Map(flow.agents.map(agent => [agent.id, agent]))
  const layers = []
  let frontier = flow.agents.filter(agent => remaining.get(agent.id) === 0).map(agent => agent.id)
  while (frontier.length > 0) {
    layers.push(frontier.map(id => agentById.get(id)))
    const following = []
    for (const id of frontier) {
      for (const child of next.get(id)) {
        const left = remaining.get(child) - 1
        remaining.set(child, left)
        if (left === 0) following.push(child)
      }
    }
    frontier = following
  }
  return layers
}

function blocksToText(blocks) {
  if (!Array.isArray(blocks)) return ''
  const parts = []
  for (const block of blocks) {
    if (block !== null && typeof block === 'object' && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text)
    }
  }
  return parts.join('\n').trim()
}

function truncateFeed(text, limit) {
  if (text.length <= limit) return text
  return `${text.slice(0, limit)}\n\n[… truncated, ${text.length - limit} more characters]`
}

function upstreamSections(flow, agent, outputs, inputState) {
  const agentById = new Map(flow.agents.map(item => [item.id, item]))
  const sections = []
  for (const edge of flow.edges) {
    if (edge.to !== agent.id) continue
    const record = outputs.get(edge.from)
    const source = agentById.get(edge.from)
    if (source === undefined) continue
    if (record === undefined) {
      const status = inputState instanceof Map ? inputState.get(edge.from) : undefined
      sections.push([
        `### ${source.name} (${source.id})`,
        '',
        edge.wait === false
          ? `(non-blocking input, not available when this node started: ${status === 'pending' || status === 'running' ? 'still running' : String(status ?? 'not available')}. Its output is NOT included; do not wait for it.)`
          : `(blocking input, not completed when this node started: ${String(status ?? 'not available')})`,
      ].join('\n'))
      continue
    }
    if (edge.feed === 'none') {
      sections.push(`### ${source.name}\n(connection set to "none": only the ordering was passed on)`)
      continue
    }
    if (edge.feed === 'structured') {
      const body = record.structured === undefined
        ? truncateFeed(record.text, FULL_FEED_CHARS)
        : truncateFeed(JSON.stringify(record.structured, null, 2), FULL_FEED_CHARS)
      sections.push(`### ${source.name} (structured output)\n\n\`\`\`json\n${body}\n\`\`\``)
      continue
    }
    if (edge.feed === 'summary') {
      sections.push(`### ${source.name} (summary)\n\n${truncateFeed(record.text, SUMMARY_FEED_CHARS)}`)
      continue
    }
    sections.push(`### ${source.name} (full output)\n\n${truncateFeed(record.text, FULL_FEED_CHARS)}`)
  }
  return sections
}

function toolPermissionPrompt(agent) {
  const permissions = agent.permissions
  if (permissions === null || typeof permissions !== 'object' || permissions.mode === 'all') return ''
  const tools = Array.isArray(permissions.tools) ? permissions.tools : []
  if (permissions.mode === 'capability') {
    const selected = Array.isArray(permissions.capabilities) ? permissions.capabilities : []
    return selected.length === 0
      ? 'Your capability set is empty: tool calls are rejected. Work from your instructions and answer directly.'
      : `Your permitted capabilities are exactly: ${selected.map(capability => CAPABILITY_LABELS[capability] ?? capability).join('; ')}. Calls outside these capabilities are rejected, including writing files or running commands when those capabilities are absent.`
  }
  if (permissions.mode === 'allow') {
    const list = tools.map(tool => `\`${tool}\``).join(', ')
    const structured = agent.output.format === 'json' ? ', plus `structured_output` for the final result' : ''
    return tools.length === 0
      ? 'Your allow list is empty: tool calls are rejected. Work from your instructions and answer directly.'
      : `You may only call these tools: ${list}${structured}. Every other tool call is rejected.`
  }
  if (tools.length === 0) return ''
  return `Do not call these tools: ${tools.map(tool => `\`${tool}\``).join(', ')}. Those calls are rejected.`
}

function buildNodePrompt(flow, agent, flowPath, outputs, inputState, access) {
  const sections = []
  sections.push(`# Agent flow node: ${agent.name}`)
  sections.push(
    `You are one node of the saved agent flow "${flow.name}". `
    + 'Do this node\'s work completely, then return the deliverable as your final message. '
    + 'Do not talk about the flow engine, and do not ask questions unless the task is impossible to do.',
  )
  const delegationAllowed = nodeMayDelegate(agent.permissions)
  if (flow.execution === 'session') {
    sections.push(
      'You run as an independent DeepSeek Harness session with your own conversation. '
      + (delegationAllowed
        ? 'Team mode is on for this session: you may create subagents of your own with the `subagent` tool '
          + '(and coordinate them with your Team tools) whenever that helps this node\'s work.'
        : 'Your permissions do not include delegation, so do this node\'s work directly.'),
    )
  }
  if (flow.description.trim() !== '') {
    sections.push('## Flow goal')
    sections.push(flow.description.trim())
  }
  if (flow.brief.trim() !== '') {
    sections.push('## Task brief (the original request this flow was designed for)')
    sections.push(flow.brief.trim())
  }
  sections.push('## Your role (README)')
  sections.push(agent.readme.trim() === ''
    ? `(The README of this agent is empty. Act as "${agent.name}".)`
    : agent.readme.trim())
  const permissionsText = toolPermissionPrompt(agent)
  if (permissionsText !== '') {
    sections.push('## Tool permissions')
    sections.push(permissionsText)
  }
  if (access !== undefined) {
    const rows = []
    if (typeof access.projectCwd === 'string' && access.projectCwd !== '') {
      rows.push(`- Project folder \`${access.projectCwd}\`: read and write.`)
    }
    for (const folder of access.extraFolders ?? []) {
      rows.push(`- \`${folder.path}\`: ${folder.mode === 'write' ? 'read and write' : 'read only'}.`)
    }
    if (rows.length > 0) {
      sections.push('## Filesystem access')
      sections.push(rows.join('\n'))
      sections.push('These paths are open to the file tools without extra approval. Your tool permissions above still decide which tools you may call.')
    }
  }
  const upstream = upstreamSections(flow, agent, outputs, inputState)
  if (upstream.length > 0) {
    sections.push('## Upstream results (use them as input)')
    sections.push(upstream.join('\n\n'))
  }
  const incoming = flow.edges.filter(edge => edge.to === agent.id)
  if (incoming.length > 0) {
    const blocking = incoming.filter(edge => edge.wait !== false)
    const weak = incoming.filter(edge => edge.wait === false)
    const sourceName = (edge) => {
      const source = flow.agents.find(item => item.id === edge.from)
      return source === undefined ? edge.from : `${source.name} (${source.id})`
    }
    sections.push('## Input status')
    for (const edge of incoming) {
      const record = outputs.get(edge.from)
      const status = typeof inputState?.get === 'function' ? (inputState.get(edge.from) ?? 'pending') : (record === undefined ? 'pending' : 'completed')
      sections.push(`- ${sourceName(edge)}: ${edge.wait === false ? 'non-blocking' : 'blocking'}, status when this node started: ${status}, feed: ${edge.feed}${record === undefined ? ' (no output included)' : ` (${record.outputText.length} chars)`}`)
    }
    sections.push(
      blocking.length === 0
        ? 'This node has no blocking upstream: start now and do not wait for other agents.'
        : `All ${blocking.length} blocking upstream output(s) are complete and included above. Do not wait for any other input; start this node's work now.`,
    )
    if (weak.length > 0) {
      const missing = weak.filter(edge => outputs.get(edge.from) === undefined)
      if (missing.length > 0) {
        sections.push(`Non-blocking inputs not included (${missing.map(sourceName).join(', ')}): they are still running or finished late. Do not wait for them.`)
      }
    }
  }
  sections.push('## Output requirements')
  if (agent.output.format === 'json') {
    sections.push(flow.execution === 'session'
      ? '- Output format: one JSON object and nothing else, as your final message. '
        + 'The flow stores that object as this node\'s result.'
      : '- Output format: one JSON object. Submit it with the `structured_output` tool; '
        + 'a plain text answer is not accepted as this node\'s result.')
    if (flow.execution === 'session' && agent.output.schema !== null) {
      sections.push('The object is expected to match this JSON schema:')
    }
    if (agent.output.schema !== null) {
      sections.push('')
      sections.push('The submitted object must match this JSON schema:')
      sections.push('')
      sections.push('```json')
      sections.push(JSON.stringify(agent.output.schema, null, 2))
      sections.push('```')
    }
  } else if (agent.output.format === 'text') {
    sections.push('- Output format: plain text in your final message.')
  } else {
    sections.push('- Output format: Markdown in your final message. Put the deliverable itself in the message, not only a status line.')
  }
  sections.push('')
  sections.push('## Storage')
  sections.push(`- This flow lives at \`${flowPath}\`. Each agent has a README at \`agents/<id>/README.md\`; read it only if you need extra context.`)
  sections.push('- Do not modify files under the flow folder; the flow editor owns it.')
  return sections.join('\n')
}

/**
 * The authoritative per-node permission policy.
 *
 * An allow/deny list is enforced with `agent.ctx.tools.guard()` when the child
 * calls a tool, so it covers preset-mounted tools too — those register on the
 * child's own scope, where `tools.restrict()` is deliberately exempt. The
 * global-name restriction returned by {@link restrictionFor} is only a
 * visibility improvement on top: it hides global tools from the schema.
 * @param permissions - normalized node permissions.
 * @param allowsStructured - whether the node reports through structured output.
 * @returns the guard policy, or undefined when the node accepts every tool.
 */
function capabilityTools(permissions) {
  const selected = Array.isArray(permissions.capabilities) ? permissions.capabilities : []
  const tools = new Set()
  for (const capability of selected) {
    for (const tool of CAPABILITY_TOOLS[capability] ?? []) tools.add(tool)
  }
  return tools
}

function permissionPolicy(permissions, allowsStructured) {
  if (permissions === null || typeof permissions !== 'object' || permissions.mode === 'all') return undefined
  const configured = Array.isArray(permissions.tools) ? permissions.tools : []
  if (permissions.mode === 'capability') {
    const allow = capabilityTools(permissions)
    if (allowsStructured) allow.add('structured_output')
    const selected = Array.isArray(permissions.capabilities) ? permissions.capabilities : []
    return {
      mode: 'allow',
      allow,
      list: selected.map(capability => CAPABILITY_LABELS[capability] ?? capability),
    }
  }
  if (permissions.mode === 'allow') {
    const allow = new Set(configured)
    // The structured-output tool is created by the runtime for JSON nodes; a
    // node must always be able to report its own result.
    if (allowsStructured) allow.add('structured_output')
    return { mode: 'allow', allow, list: [...allow] }
  }
  const denied = configured.filter(tool => tool !== 'structured_output')
  return denied.length === 0 ? undefined : { mode: 'deny', deny: new Set(denied), list: denied }
}

/**
 * Install one node's permission mask on an agent scope. Used both by the
 * child-creation hook (subagent execution) and by a top-level Session node's
 * setup callback.
 * @param tools - the scoped tools service of that agent (`agentCtx.tools`).
 * @param entry - `{ filter, policy }` as computed by restrictionFor/permissionPolicy.
 * @param id - agent id used as the warning key.
 * @param warnings - warning map reported in the node record.
 * @param logger - plugin logger, optional.
 */
function installPermissionGuards(tools, entry, id, warnings, logger) {
  if (tools === undefined || tools === null) return
  if (entry.filter !== undefined) {
    try {
      tools.restrict(entry.filter)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      warnings.set(id, `tool visibility could not be narrowed: ${message}`)
      if (logger !== undefined) logger.warn(`agent-flow-studio: ${message}`)
    }
  }
  const policy = entry.policy
  if (policy === undefined) return
  try {
    // The authoritative gate: covers preset-mounted tools as well, because the
    // pipeline consults guards no matter where a tool was registered.
    tools.guard((execution) => {
      const toolName = execution !== null && typeof execution === 'object' && typeof execution.name === 'string'
        ? execution.name
        : ''
      if (toolName === '') return undefined
      if (policy.mode === 'allow') {
        return policy.allow.has(toolName)
          ? undefined
          : `Tool "${toolName}" is not enabled for this agent-flow node. Permitted tools: ${policy.list.join(', ')}.`
      }
      return policy.deny.has(toolName)
        ? `Tool "${toolName}" is blocked by this agent-flow node's deny list.`
        : undefined
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    warnings.set(id, `tool permission could not be enforced: ${message}`)
    if (logger !== undefined) logger.warn(`agent-flow-studio: ${message}`)
  }
}

function restrictionFor(permissions, knownNames) {
  if (permissions === null || typeof permissions !== 'object' || permissions.mode === 'all') return undefined
  // Only the global tool catalog is enumerable here. In the Web composition an
  // agent preset mounts most tools on the agent's own scope, so an `allow` list
  // would hide every preset tool the node legitimately needs. Hide only the
  // known global tools the permissions exclude; the execution guard remains the
  // authoritative gate for preset-mounted tools.
  if (permissions.mode === 'capability') {
    const chosen = capabilityTools(permissions)
    const denied = [...knownNames].filter(name => !chosen.has(name))
    return denied.length === 0 ? undefined : { deny: denied }
  }
  const chosen = permissions.tools.filter(tool => knownNames.has(tool))
  if (permissions.mode === 'allow') {
    const denied = [...knownNames].filter(name => !chosen.includes(name))
    return denied.length === 0 ? undefined : { deny: denied }
  }
  return chosen.length === 0 ? undefined : { deny: chosen }
}

function newRunId() {
  const now = new Date()
  const pad = value => String(value).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `run-${stamp}-${randomUUID().slice(0, 4)}`
}

function writeRunRecord(runDir, record) {
  writeFileAtomic(join(runDir, 'run.json'), `${JSON.stringify(record, null, 2)}\n`)
}

/** One human-readable JSON-Schema mismatch, or undefined when the value matches. */
function jsonSchemaProblem(schema, value, path = '$') {
  if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) return undefined
  const fail = (detail) => `${path}: ${detail}`
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type]
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value
    const ok = types.some((type) => {
      if (type === actual) return true
      return type === 'number' && typeof value === 'number'
    })
    if (!ok) return fail(`expected ${types.join(' | ')}, got ${actual}`)
  }
  if (schema.const !== undefined && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    return fail(`expected constant ${JSON.stringify(schema.const)}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(value))) {
    return fail(`expected one of ${schema.enum.map((item) => JSON.stringify(item)).join(', ')}`)
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) return fail(`shorter than ${schema.minLength} characters`)
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return fail(`longer than ${schema.maxLength} characters`)
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern).test(value)) return fail(`does not match pattern ${schema.pattern}`)
      } catch {
        // An unparsable pattern is ignored rather than failing every output.
      }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return fail(`less than ${schema.minimum}`)
    if (typeof schema.maximum === 'number' && value > schema.maximum) return fail(`greater than ${schema.maximum}`)
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return fail(`fewer than ${schema.minItems} items`)
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return fail(`more than ${schema.maxItems} items`)
    if (schema.items !== null && typeof schema.items === 'object' && !Array.isArray(schema.items)) {
      for (let index = 0; index < value.length; index += 1) {
        const problem = jsonSchemaProblem(schema.items, value[index], `${path}[${index}]`)
        if (problem !== undefined) return problem
      }
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const properties = schema.properties !== null && typeof schema.properties === 'object' ? schema.properties : {}
    const required = Array.isArray(schema.required) ? schema.required : []
    for (const key of required) {
      if (!Object.hasOwn(value, key)) return fail(`missing required property "${key}"`)
    }
    for (const [key, child] of Object.entries(properties)) {
      if (!Object.hasOwn(value, key)) continue
      const problem = jsonSchemaProblem(child, value[key], `${path}.${key}`)
      if (problem !== undefined) return problem
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(properties, key)) return fail(`unexpected property "${key}"`)
      }
    }
  }
  return undefined
}

/** Reject an empty output or one that contradicts the declared JSON schema. */
function validateNodeOutput(agent, outcome) {
  if (agent.output.format === 'json') {
    if (outcome.structured === undefined) throw new Error('agent finished without a structured JSON object')
    const schema = agent.output.schema
    if (schema !== null && schema !== undefined) {
      const problem = jsonSchemaProblem(schema, outcome.structured)
      if (problem !== undefined) throw new Error(`output does not match the declared JSON schema: ${problem}`)
    }
    return
  }
  if (typeof outcome.outputText !== 'string' || outcome.outputText.trim() === '') {
    throw new Error('agent produced an empty final message')
  }
}

/** The permission preset the parent Session currently uses, when resolvable. */
function parentPermissionPreset(ctx, parent) {
  try {
    const presets = ctx.get('permissionPresets')
    if (presets === undefined || typeof presets.current !== 'function') return undefined
    const name = presets.current(parent.session)
    return typeof name === 'string' && name !== '' && name !== 'custom' ? name : undefined
  } catch {
    return undefined
  }
}

/**
 * Decide the permission preset (sandbox mode + approval policy) for a node.
 * Defaults to the parent Session's preset, so a node runs with the same file
 * access as the conversation that started it instead of the deployment default
 * workspace-write/ask (which would ask for approval on every file outside the
 * per-run folder).
 */
function nodePermissionPreset(ctx, config, parent, flow) {
  const override = config !== null && typeof config === 'object' ? config.sessionPermissionPreset : undefined
  if (typeof override === 'string' && override !== '' && override !== 'inherit') return override
  const inherited = parentPermissionPreset(ctx, parent)
  // A read-only extra folder can only be enforced by a confined sandbox. When the
  // inherited preset is unrestricted but the flow declares read-only folders, run
  // the node under workspace-write instead (project + write folders stay writable).
  const hasReadOnlyExtra = Array.isArray(flow?.extraFolders) && flow.extraFolders.some(folder => folder.mode === 'read')
  if (hasReadOnlyExtra && inherited === 'danger-full-access') return 'workspace-write'
  return inherited
}

/**
 * Canonical directory for a registered root. The sandbox rejects symlinked
 * grants (macOS `/tmp` -> `/private/tmp`), so every root is resolved first.
 */
function physicalDirectory(path) {
  try {
    if (typeof path !== 'string' || path === '') return undefined
    const real = realpathSync(path)
    return statSync(real).isDirectory() ? real : undefined
  } catch {
    return undefined
  }
}

/** Folders the node may reach, keeping only directories that really exist. */
function folderAccessPlan(flow, projectCwd) {
  const extraFolders = []
  for (const folder of Array.isArray(flow.extraFolders) ? flow.extraFolders : []) {
    if (physicalDirectory(folder.path) === undefined) continue
    extraFolders.push(folder)
  }
  return {
    projectCwd: typeof projectCwd === 'string' && projectCwd !== '' ? projectCwd : undefined,
    extraFolders,
  }
}

/** Writable roots every node of a run gets: its project folder plus write-mode extra folders. */
function folderAccessRoots(access) {
  if (access === undefined) return []
  const roots = []
  if (typeof access.projectCwd === 'string' && access.projectCwd !== '') roots.push(access.projectCwd)
  for (const folder of access.extraFolders ?? []) {
    if (folder.mode === 'write') roots.push(folder.path)
  }
  return roots
}

/**
 * Grant the node Session access to its project folder and the flow's extra
 * folders. Reads are unrestricted in the DSH file sandbox; writes need a
 * writable root, so only `write` folders (and the project folder) are registered.
 */
function applyFolderAccess(ctx, session, access) {
  const sandbox = ctx.get('sandboxPolicy')
  if (sandbox === undefined || typeof sandbox.registerWritableRoot !== 'function') return
  const registered = new Set()
  for (const root of folderAccessRoots(access)) {
    const physical = physicalDirectory(root)
    if (physical === undefined || registered.has(physical)) continue
    registered.add(physical)
    try {
      sandbox.registerWritableRoot(session, physical)
    } catch {
      // One unusable root must not poison the whole sandbox policy.
    }
  }
}

/** Apply a node's permission preset to a freshly created Session/Agent. */
function applyPermissionPreset(ctx, session, preset, logger) {
  if (preset === undefined) return
  try {
    const presets = ctx.get('permissionPresets')
    if (presets === undefined || typeof presets.set !== 'function') return
    presets.set(session, preset)
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: could not apply node permission preset: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/* -------------------------------------------------- independent sessions -- */

/** The parent session's working directory, when the Session records one. */
function nodeCwd(parent) {
  try {
    const cwd = parent.session.header?.cwd
    if (typeof cwd === 'string' && cwd !== '') return cwd
  } catch {
    // Fall through to the working-directory service.
  }
  try {
    const workingDirectory = parent.ctx.get?.('workingDirectory')
    const value = workingDirectory?.get?.(parent)
    if (typeof value === 'string' && value !== '') return value
  } catch {
    // No working directory service; the session simply keeps no cwd.
  }
  return undefined
}

/** The parent's current model route, so node sessions run on the same route. */
function parentRoute(parent) {
  try {
    const config = parent.session.requestHeader?.()?.config
    if (config !== undefined && config !== null
      && typeof config.provider === 'string' && typeof config.model === 'string') {
      return {
        provider: config.provider,
        model: config.model,
        ...(config.reasoningEffort === undefined ? {} : { reasoningEffort: config.reasoningEffort }),
      }
    }
  } catch {
    // Fall back to creation options.
  }
  const options = parent.options !== null && typeof parent.options === 'object' ? parent.options : {}
  return {
    ...(typeof options.provider === 'string' ? { provider: options.provider } : {}),
    ...(typeof options.model === 'string' ? { model: options.model } : {}),
    ...(options.reasoningEffort === undefined ? {} : { reasoningEffort: options.reasoningEffort }),
    ...(typeof options.maxTokens === 'number' ? { maxTokens: options.maxTokens } : {}),
  }
}

/**
 * Choose the Team ("Team agents") mode for one node Session. Node Sessions are
 * separate roots, so they do not inherit the parent Session's Team selection on
 * their own; without this they open with Team agents off and no Team guidance.
 * `sessionTeamMode: 'inherit' | 'on' | 'off'` overrides the behavior.
 */
function nodeTeamEnabled(ctx, config, parent) {
  const override = config !== null && typeof config === 'object' ? config.sessionTeamMode : undefined
  if (override === 'on') return true
  if (override === 'off') return false
  try {
    const teams = ctx.get('agentTeams')
    const parentState = teams?.isEnabled?.(parent)
    // A Session without a recorded selection behaves like the deployment default,
    // which is Team enabled for fresh conversations.
    return parentState === undefined ? true : parentState === true
  } catch {
    return true
  }
}

/** Apply the chosen Team mode to a freshly created node root Session. */
async function syncNodeTeamMode(ctx, config, agent, parent, signal, logger) {
  const teams = ctx.get('agentTeams')
  if (teams === undefined || typeof teams.setEnabled !== 'function') return
  const enabled = nodeTeamEnabled(ctx, config, parent)
  try {
    await teams.setEnabled(agent, enabled, signal)
  } catch (error) {
    if (logger !== undefined) logger.warn(`agent-flow-studio: could not set node Team mode: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Whether a node's permissions leave delegation (subagent tools) available. */
function nodeMayDelegate(permissions) {
  if (permissions === null || typeof permissions !== 'object') return true
  if (permissions.mode === 'all') return true
  if (permissions.mode === 'capability') {
    return Array.isArray(permissions.capabilities) && permissions.capabilities.includes('delegate')
  }
  const names = Array.isArray(permissions.tools) ? permissions.tools : []
  return permissions.mode === 'allow'
    ? names.some(name => ['subagent', 'send_message', 'list_agents'].includes(name))
    : !names.some(name => ['subagent', 'send_message', 'list_agents'].includes(name))
}

/** The parent's composed agent preset, so top-level node sessions match it. */
function parentPreset(parent) {
  try {
    const presets = parent.ctx.get?.('agentPresets')
    const composed = presets?.composedPreset?.(parent.ctx)
    return typeof composed === 'string' && composed !== '' ? composed : undefined
  } catch {
    return undefined
  }
}

/** Parse the JSON object a session-mode JSON node must return as its answer. */
function parseJsonFinal(text) {
  let candidate = text.trim()
  const fenced = candidate.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/)
  if (fenced !== null) candidate = fenced[1].trim()
  let value
  try {
    value = JSON.parse(candidate)
  } catch (error) {
    return { error: `final message is not valid JSON: ${error.message}` }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { error: 'final message is valid JSON but not an object' }
  }
  return { value }
}

/** Text of the last assistant message committed at or after `afterSeq`. */
function lastAssistantText(session, afterSeq) {
  let events = []
  try {
    const snapshot = session.snapshotEvents?.()
    if (Array.isArray(snapshot)) events = snapshot
  } catch {
    events = []
  }
  let text = ''
  let reason
  for (const event of events) {
    if (event === null || typeof event !== 'object' || event.seq < afterSeq) continue
    if (event.type === 'assistant/message') {
      const candidate = blocksToText(event.data?.message?.content)
      if (candidate !== '') text = candidate
    }
    if (event.type === 'turn/end') reason = event.data?.reason
  }
  return { text, reason }
}

/**
 * Run one flow node as an independent top-level Session.
 *
 * The node agent gets its own Session and conversation, is created at delegation
 * depth 0, and may therefore spawn its own subagents (when its capabilities
 * allow delegation). The runner drives it with one follow-up prompt, waits for
 * the turn and any subagent tree work, captures the final assistant message, and
 * disposes the live agent; the Session log stays persisted for inspection.
 */
async function runNodeAsSession(options) {
  const { ctx, config, flow, agent, parent, prompt, signal, filter, policy, logger, restrictionWarnings, sessionRef, sessionWorkspace, folderAccess, permissionPreset } = options
  let handle
  try {
    const cwd = nodeCwd(parent) ?? (typeof process.cwd === 'function' ? process.cwd() : undefined)
    const preset = parentPreset(parent)
    // The Web host creates ordinary sessions through its Session controller: that
    // path composes the agent preset (and therefore the tool catalog) for the new
    // session. Creating an Agent directly bypasses preset composition, so the
    // controller is preferred and the raw factory is only a fallback.
    const controller = ctx.get('sessionController')
    let liveAgent
    let sessionId
    if (controller !== undefined && typeof controller.create === 'function') {
      // Nodes of one run share the run's own workspace folder, so the sidebar
      // shows this run's agent conversations as one nested-looking group.
      const workspaceId = sessionWorkspace !== undefined && typeof sessionWorkspace.workspaceId === 'string'
        ? sessionWorkspace.workspaceId
        : undefined
      const created = await controller.create({
        ...(workspaceId === undefined ? { cwd } : { workspaceId }),
        ...(preset === undefined ? {} : { agentPreset: preset }),
      })
      sessionId = created.sessionId
      sessionRef.id = sessionId
      const agentsRegistry = ctx.get('agents')
      liveAgent = agentsRegistry?.get?.(sessionId)
      if (liveAgent === undefined) {
        throw new FlowError('session-not-live', `session "${sessionId}" was created but has no live agent`)
      }
      // The node's Session lives in the run folder, but it must work on the
      // parent project (and any flow extra folders): inherit the parent's
      // permission preset, register those roots as writable, and use the
      // project as the effective working directory.
      applyPermissionPreset(ctx, liveAgent.session, permissionPreset, logger)
      applyFolderAccess(ctx, liveAgent.session, folderAccess)
      if (cwd !== undefined) {
        try {
          await ctx.get('workingDirectory')?.set?.(liveAgent, cwd, signal)
        } catch (error) {
          if (logger !== undefined) logger.warn(`agent-flow-studio: could not set the node working directory: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      // A stable, human-readable title: node id + its brief function.
      try {
        const titleText = `${agent.id} · ${agent.name}`.slice(0, 60)
        ctx.get('sessionTitle')?.rename?.(liveAgent.session, titleText)
      } catch (error) {
        if (logger !== undefined) logger.warn(`agent-flow-studio: could not rename the node session: ${error instanceof Error ? error.message : String(error)}`)
      }
      await syncNodeTeamMode(ctx, config, liveAgent, parent, signal, logger)
      if (filter !== undefined || policy !== undefined) {
        installPermissionGuards(liveAgent.ctx.tools, { filter, policy }, sessionId, restrictionWarnings, logger)
      }
    } else {
      const sessionIdReserved = randomUUID()
      const route = parentRoute(parent)
      const agents = ctx.get('agents')
      if (agents === undefined || typeof agents.create !== 'function') {
        throw new FlowError('no-agent-factory', 'independent-session execution needs the session controller or the agents service')
      }
      handle = await agents.create({
        sessionId: sessionIdReserved,
        signal,
        ...(cwd === undefined && preset === undefined
          ? {}
          : { meta: { ...(cwd === undefined ? {} : { cwd }), ...(preset === undefined ? {} : { agentPreset: preset }) } }),
        ...(Object.keys(route).length === 0 ? {} : { agentOptions: route }),
        setup(childCtx) {
          if (filter !== undefined || policy !== undefined) {
            installPermissionGuards(childCtx.tools, { filter, policy }, sessionIdReserved, restrictionWarnings, logger)
          }
        },
      })
      liveAgent = handle.agent
      sessionId = sessionIdReserved
      sessionRef.id = sessionId
      applyPermissionPreset(ctx, liveAgent.session, permissionPreset, logger)
      applyFolderAccess(ctx, liveAgent.session, folderAccess)
      await syncNodeTeamMode(ctx, config, liveAgent, parent, signal, logger)
    }
    const startSeq = liveAgent.session.seq
    liveAgent.followup({
      role: 'user',
      id: randomUUID(),
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'user' },
    })
    await liveAgent.whenIdle()
    // A node that delegated to subagents may still receive completion notices;
    // join that work until the session stays quiet.
    for (let round = 0; round < 32; round += 1) {
      signal.throwIfAborted()
      let joined = false
      try {
        joined = await ctx.subagents.waitForTreeWork(liveAgent)
      } catch {
        joined = false
      }
      await liveAgent.whenIdle()
      if (!joined) break
    }
    signal.throwIfAborted()
    const captured = lastAssistantText(liveAgent.session, startSeq)
    const reasonKind = captured.reason !== null && typeof captured.reason === 'object' && typeof captured.reason.kind === 'string'
      ? captured.reason.kind
      : undefined
    const failure = captured.reason !== undefined && reasonKind !== 'completed'
      ? (captured.reason.error !== null && typeof captured.reason.error === 'object' && typeof captured.reason.error.message === 'string'
        ? captured.reason.error.message
        : reasonKind)
      : undefined
    if (failure !== undefined) throw new Error(`session turn ended with "${String(failure)}"`)
    if (captured.text === '') throw new Error('session produced an empty final message')
    let structured
    let outputText = captured.text
    if (agent.output.format === 'json') {
      const parsed = parseJsonFinal(captured.text)
      if (parsed.error !== undefined) throw new Error(parsed.error)
      structured = parsed.value
      outputText = JSON.stringify(structured, null, 2)
    }
    return { text: captured.text, structured, outputText, sessionId }
  } finally {
    if (handle !== undefined) {
      try {
        await handle.dispose()
      } catch (error) {
        if (logger !== undefined) logger.warn(`agent-flow-studio: disposing session node failed: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}

async function executeFlow(options) {
  const {
    ctx, config, root, flowId, parent, signal, logger,
    knownTools, restrictions, restrictionWarnings,
  } = options
  const { flow, dir } = readFlowFile(root, flowId)
  const provider = ctx.subagents.getProvider('spawn') !== undefined
    ? 'spawn'
    : ctx.subagents.getProvider('fork') !== undefined ? 'fork' : undefined
  if (flow.execution === 'subagent' && provider === undefined) {
    throw new FlowError('no-provider', 'no in-process subagent provider is registered (expected "spawn" or "fork")')
  }
  if (flow.execution === 'session' && typeof ctx.get('agents')?.create !== 'function') {
    throw new FlowError('no-agent-factory', 'independent-session execution needs the agents service (load an agent-loop plugin)')
  }
  const runId = newRunId()
  // Activation-time cleanup may run before the Workspace registry is ready; a
  // real run is the reliable point to drop run folders that no longer hold
  // Sessions (e.g. after their sessions were deleted outside the editor).
  try {
    await cleanupEmptyRunWorkspaces(ctx, logger)
  } catch {
    // Cleanup is best-effort and must never block the run.
  }
  // One workspace folder per run holds all this run's independent Sessions.
  let sessionWorkspace
  if (flow.execution === 'session' && typeof ctx.get('sessionController')?.create === 'function') {
    const projectCwd = nodeCwd(parent) ?? (typeof process.cwd === 'function' ? process.cwd() : undefined)
    if (projectCwd !== undefined) {
      sessionWorkspace = await prepareRunWorkspace(ctx, config, flow, projectCwd, logger)
    }
  }
  const runDir = join(dir, 'runs', runId)
  mkdirSync(runDir, { recursive: true })
  const startedAt = new Date().toISOString()
  const startedMs = Date.now()
  const records = new Map()
  const outputs = new Map()
  let failureMessage = ''

  const recordOf = (agent) => {
    if (!records.has(agent.id)) {
      records.set(agent.id, {
        id: agent.id,
        name: agent.name,
        status: 'pending',
        chars: 0,
        durationMs: 0,
        childId: '',
        error: '',
      })
    }
    return records.get(agent.id)
  }

  const agentById = new Map(flow.agents.map(agent => [agent.id, agent]))
  for (const agent of flow.agents) recordOf(agent)
  // Which upstream outputs block this node's start (`wait: false` edges are
  // non-blocking). Captured for the prompt so the agent knows what is missing.
  const gatingDepsOf = (agent) => flow.edges
    .filter(edge => edge.to === agent.id && edge.wait !== false)
    .map(edge => edge.from)
  const captureInputState = (agent) => {
    const state = new Map()
    for (const edge of flow.edges) {
      if (edge.to !== agent.id) continue
      state.set(edge.from, recordOf(agentById.get(edge.from) ?? agent).status)
    }
    return state
  }

  const runNode = async (agent) => {
    const record = recordOf(agent)
    if (signal.aborted) {
      record.status = 'skipped'
      record.error = 'run aborted'
      return
    }
    const inputState = captureInputState(agent)
    const folderAccess = folderAccessPlan(flow, nodeCwd(parent))
    const permissionPreset = nodePermissionPreset(ctx, config, parent, flow)
    const prompt = buildNodePrompt(flow, agent, dir, outputs, inputState, folderAccess)
    const nodeSessionId = randomUUID()
    const sessionRef = { id: '' }
    const reportSessionId = () => (sessionRef.id === '' ? nodeSessionId : sessionRef.id)
    const filter = restrictionFor(agent.permissions, knownTools)
    const policy = permissionPolicy(agent.permissions, agent.output.format === 'json')
    if (flow.execution === 'subagent' && (filter !== undefined || policy !== undefined || folderAccess !== undefined)) {
      restrictions.set(nodeSessionId, { filter, policy, folderAccess, permissionPreset })
    }
    const nodeStarted = Date.now()
    record.status = 'running'
    record.waitsFor = gatingDepsOf(agent)
    record.execution = flow.execution
    record.childId = nodeSessionId
    record.sessionId = nodeSessionId
    let activation
    try {
      let outcome
      if (flow.execution === 'session') {
        outcome = await runNodeAsSession({
          ctx, config, flow, agent, parent, prompt, signal,
          filter, policy, logger, restrictionWarnings, sessionRef, sessionWorkspace,
          folderAccess, permissionPreset,
        })
      } else {
        const request = {
          provider,
          label: `${flow.name} · ${agent.name}`,
          childId: nodeSessionId,
          prompt: [{ type: 'text', text: prompt }],
          parent,
          signal,
          delivery: 'caller',
        }
        if (agent.output.format === 'json' && agent.output.schema !== null) request.outputSchema = agent.output.schema
        activation = await ctx.subagents.startActivation(request)
        const result = await activation.result
        const text = blocksToText(result.output)
        const structured = result.structured
        if (result.stopReason !== 'completed') {
          const detail = typeof result.diagnostic === 'string' && result.diagnostic !== '' ? `: ${result.diagnostic}` : ''
          throw new Error(`agent stopped with reason "${result.stopReason}"${detail}`)
        }
        if (agent.output.format === 'json') {
          if (structured === undefined) throw new Error('agent finished without submitting structured output')
        } else if (text === '') {
          throw new Error('agent produced an empty final message')
        }
        const outputText = agent.output.format === 'json' ? JSON.stringify(structured, null, 2) : text
        outcome = { text, structured, outputText }
      }
      validateNodeOutput(agent, outcome)
      const outputText = outcome.outputText
      record.sessionId = typeof outcome.sessionId === 'string' && outcome.sessionId !== '' ? outcome.sessionId : reportSessionId()
      record.childId = record.sessionId
      outputs.set(agent.id, {
        text: outcome.text === '' ? outputText : outcome.text,
        structured: outcome.structured,
        outputText,
      })
      record.status = 'completed'
      record.chars = outputText.length
      record.durationMs = Date.now() - nodeStarted
      const warning = restrictionWarnings.get(nodeSessionId)
      if (warning !== undefined) record.error = warning
      writeFileAtomic(join(runDir, `${agent.id}.md`), [
        `# ${agent.name} (${agent.id})`,
        '',
        `- status: completed`,
        `- duration: ${record.durationMs} ms`,
        `- execution: ${flow.execution}`,
        `- ${flow.execution === 'session' ? 'session' : 'child session'}: \`${record.sessionId}\``,
        `- output format: ${agent.output.format}`,
        '',
        '## Prompt',
        '',
        prompt,
        '',
        '## Output',
        '',
        outputText,
        '',
      ].join('\n'))
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      record.status = 'failed'
      record.durationMs = Date.now() - nodeStarted
      record.error = message
      record.sessionId = reportSessionId()
      record.childId = record.sessionId
      if (failureMessage === '') failureMessage = `${agent.name} (${agent.id}): ${message}`
      try {
        writeFileAtomic(join(runDir, `${agent.id}.md`), [
          `# ${agent.name} (${agent.id})`,
          '',
          `- status: failed`,
          `- duration: ${record.durationMs} ms`,
          `- execution: ${flow.execution}`,
          `- ${flow.execution === 'session' ? 'session' : 'child session'}: \`${record.sessionId}\``,
          `- error: ${message}`,
          '',
          '## Prompt',
          '',
          prompt,
          '',
        ].join('\n'))
      } catch {
        // A failed diagnostic write must not hide the original failure.
      }
      if (logger !== undefined) logger.warn(`agent-flow-studio: node "${agent.id}" failed: ${message}`)
    } finally {
      // A local child stays resident after its turn until its activation is
      // disposed, and resident children consume the tree's activation capacity.
      // Release this node before the next one starts, so a long flow never
      // exhausts maxActiveSubagents. The independent session runner disposes its
      // own agent handle.
      if (activation !== undefined) {
        try {
          await activation.dispose()
        } catch (error) {
          if (logger !== undefined) logger.warn(`agent-flow-studio: disposing node "${agent.id}" failed: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
      restrictions.delete(nodeSessionId)
      restrictionWarnings.delete(nodeSessionId)
    }
  }

  // Dependency-driven scheduler: a node starts once every blocking upstream
  // completed. Non-blocking (`wait: false`) upstreams never hold it back, and
  // their late output is simply absent from the prompt.
  const running = new Map()
  const startable = (agent, slots) => {
    if (slots <= 0) return false
    if (recordOf(agent).status !== 'pending') return false
    return gatingDepsOf(agent).every((depId) => recordOf(agentById.get(depId) ?? agent).status === 'completed')
  }
  const blockReasonOf = (agent) => {
    for (const depId of gatingDepsOf(agent)) {
      const status = recordOf(agentById.get(depId) ?? agent).status
      if (status === 'failed' || status === 'skipped') return 'an upstream agent did not complete'
    }
    return undefined
  }
  try {
    for (;;) {
      for (const agent of flow.agents) {
        const record = recordOf(agent)
        if (record.status !== 'pending') continue
        const reason = blockReasonOf(agent)
        if (reason !== undefined) {
          record.status = 'skipped'
          record.error = reason
        }
      }
      if (signal.aborted) break
      for (const agent of flow.agents) {
        if (running.size >= flow.concurrency) break
        if (!startable(agent, flow.concurrency - running.size)) continue
        const promise = runNode(agent)
        running.set(agent.id, promise)
        const release = () => { running.delete(agent.id) }
        promise.then(release, release)
      }
      if (running.size === 0) break
      await Promise.race([...running.values()])
    }
  } catch (error) {
    failureMessage = failureMessage === '' ? (error instanceof Error ? error.message : String(error)) : failureMessage
    if (logger !== undefined) logger.warn(`agent-flow-studio: run ${runId} failed: ${failureMessage}`)
  }
  await Promise.allSettled([...running.values()])

  for (const agent of flow.agents) {
    const record = recordOf(agent)
    if (record.status === 'pending' || record.status === 'running') {
      record.status = 'skipped'
      if (record.error === '') record.error = 'not executed'
    }
  }

  const nodeRows = flow.agents.map(agent => records.get(agent.id))
  const okCount = nodeRows.filter(row => row.status === 'completed').length
  const failedCount = nodeRows.filter(row => row.status === 'failed').length
  const skippedCount = nodeRows.filter(row => row.status === 'skipped').length
  const aborted = signal.aborted
  const status = aborted ? 'aborted' : failedCount > 0 ? 'failed' : 'completed'
  const finishedAt = new Date().toISOString()
  const durationMs = Date.now() - startedMs

  writeRunRecord(runDir, {
    schemaVersion: 1,
    runId,
    flowId: flow.id,
    flowName: flow.name,
    status,
    startedAt,
    finishedAt,
    durationMs,
    execution: flow.execution,
    provider: flow.execution === 'subagent' ? provider : null,
    sessionWorkspace: sessionWorkspace === undefined || sessionWorkspace.workspaceId === undefined
      ? null
      : { workspaceId: sessionWorkspace.workspaceId, dir: sessionWorkspace.runDir },
    parentSessionId: parent.id,
    nodeCount: nodeRows.length,
    okCount,
    failedCount,
    skippedCount,
    nodes: nodeRows.map(row => ({ ...row })),
    error: failureMessage === '' ? null : failureMessage,
  })

  const summaryLines = []
  summaryLines.push(`Flow "${flow.name}" ${status === 'completed' ? 'completed' : status === 'aborted' ? 'was aborted' : 'failed'}.`)
  summaryLines.push(`- run: \`${runId}\` (execution: ${flow.execution}${flow.execution === 'subagent' ? `, provider: ${provider}` : ', each node is an independent session'}, ${nodeRows.length} nodes, ${okCount} ok, ${failedCount} failed, ${skippedCount} skipped, ${durationMs} ms)`)
  summaryLines.push(`- run directory: \`${runDir}\``)
  for (const row of nodeRows) {
    const mark = row.status === 'completed' ? 'OK' : row.status === 'failed' ? 'FAILED' : 'SKIPPED'
    const extra = row.error === '' ? '' : ` — ${row.error}`
    summaryLines.push(`- ${row.name} (${row.id}): ${mark}, ${row.chars} chars${extra}`)
  }
  const summary = summaryLines.join('\n')
  return {
    status,
    flow_id: flow.id,
    run_id: runId,
    run_dir: runDir,
    node_count: nodeRows.length,
    ok_count: okCount,
    failed_count: failedCount,
    skipped_count: skippedCount,
    nodes: nodeRows.map(row => ({
      id: row.id,
      name: row.name,
      status: row.status,
      chars: row.chars,
      duration_ms: row.durationMs,
      ...(row.error === '' ? {} : { error: row.error }),
    })),
    summary,
    ...(failureMessage === '' ? {} : { failure: failureMessage }),
  }
}

/* ------------------------------------------------------------------- tools -- */

const FLOW_LIST_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    api_version: { type: 'integer' },
    flows: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          agent_count: { type: 'integer' },
          edge_count: { type: 'integer' },
          updated_at: { type: 'string' },
          review: { type: 'string' },
          dir: { type: 'string' },
        },
        required: ['id', 'name', 'description', 'agent_count', 'edge_count', 'updated_at', 'review', 'dir'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string' },
  },
  required: ['flows', 'summary'],
  additionalProperties: false,
}

const FLOW_RUN_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    status: { type: 'string' },
    flow_id: { type: 'string' },
    run_id: { type: 'string' },
    run_dir: { type: 'string' },
    node_count: { type: 'integer' },
    ok_count: { type: 'integer' },
    failed_count: { type: 'integer' },
    skipped_count: { type: 'integer' },
    nodes: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          status: { type: 'string' },
          chars: { type: 'integer' },
          duration_ms: { type: 'number' },
          error: { type: 'string' },
        },
        required: ['id', 'name', 'status', 'chars', 'duration_ms'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string' },
    failure: { type: 'string' },
  },
  required: [
    'status', 'flow_id', 'run_id', 'run_dir',
    'node_count', 'ok_count', 'failed_count', 'skipped_count', 'nodes', 'summary',
  ],
  additionalProperties: false,
}

function textResult(text) {
  return [{ type: 'text', text }]
}

const TEMPLATE_LIST_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    templates: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          description: { type: 'string' },
          readme: { type: 'string' },
          permissions: {
            type: 'object',
            properties: {
              mode: { type: 'string' },
              tools: { type: 'array', items: { type: 'string' } },
              capabilities: { type: 'array', items: { type: 'string' } },
            },
            required: ['mode'],
            additionalProperties: false,
          },
          output: {
            type: 'object',
            properties: {
              format: { type: 'string' },
              schema: { type: 'object', additionalProperties: true },
            },
            required: ['format'],
            additionalProperties: false,
          },
        },
        required: ['id', 'name', 'description', 'readme', 'permissions', 'output'],
        additionalProperties: false,
      },
    },
    summary: { type: 'string' },
  },
  required: ['templates', 'summary'],
  additionalProperties: false,
}

const FLOW_DESIGN_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    flow_id: { type: 'string' },
    name: { type: 'string' },
    status: { type: 'string' },
    review: { type: 'string' },
    directory: { type: 'string' },
    agent_count: { type: 'integer' },
    edge_count: { type: 'integer' },
    summary: { type: 'string' },
  },
  required: ['flow_id', 'name', 'status', 'review', 'directory', 'agent_count', 'edge_count', 'summary'],
  additionalProperties: false,
}

function templatesTool(root) {
  return {
    name: TEMPLATES_TOOL,
    description:
      'List the saved Agent Flow Studio agent templates (specialists): each has an id, a role README, tool permissions, and an output format. '
      + 'Use it before designing a flow so the composition reuses existing specialists instead of inventing new ones.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: TEMPLATE_LIST_OUTPUT_SCHEMA,
      render: (_args, value) => textResult(value.summary),
    },
    async execute() {
      const templates = listTemplates(root).map(template => ({
        id: template.id,
        name: template.name,
        description: template.description,
        readme: template.readme,
        permissions: template.permissions,
        output: {
          format: template.output.format,
          ...(template.output.schema === null ? {} : { schema: template.output.schema }),
        },
      }))
      const summary = templates.length === 0
        ? `No agent templates yet under ${templatesDir(root)}. Create them in Agent Flow Studio → Templates.`
        : [
          `${templates.length} agent template(s) under ${templatesDir(root)}:`,
          ...templates.map(template => [
            `### ${template.name} (\`${template.id}\`)`,
            template.description === '' ? '' : template.description,
            template.permissions.mode === 'capability'
              ? `- capabilities: ${(template.permissions.capabilities ?? []).join(', ') || '(none)'}`
              : `- tools: ${template.permissions.mode === 'all' ? 'all' : template.permissions.tools.join(', ') || '(none)'}`,
            `- output: ${template.output.format}`,
            '',
            template.readme.trim(),
          ].join('\n')),
        ].join('\n\n')
      return { templates, summary }
    },
  }
}

/**
 * Resolve one flow_design agent declaration against its template. Explicit
 * fields win; a template supplies the role README, permissions, and output.
 * @returns the normalized agent input for `normalizeFlow`.
 */
function designAgent(root, raw, index, templateById, usedIds) {
  const input = raw !== null && typeof raw === 'object' ? raw : {}
  const templateId = typeof input.template === 'string' && input.template !== '' ? input.template : undefined
  const base = templateId === undefined ? undefined : templateById.get(templateId)
  if (templateId !== undefined && base === undefined) {
    throw new FlowError('unknown-template', `unknown template "${templateId}"; call flow_templates for the current ids`)
  }
  let id = typeof input.id === 'string' && input.id !== '' ? input.id : ''
  if (id === '') {
    id = slugify(templateId ?? (typeof input.name === 'string' ? input.name : `agent-${index + 1}`)).slice(0, 32)
    if (id === '' || id === 'flow') id = `agent-${index + 1}`
  }
  let unique = id
  let counter = 1
  while (usedIds.has(unique)) {
    counter += 1
    unique = `${id.slice(0, 28)}-${counter}`
  }
  usedIds.add(unique)
  const outputInput = input.output !== null && typeof input.output === 'object' ? input.output : {}
  const baseOutput = base?.output ?? { format: 'markdown', schema: null }
  let format = typeof outputInput.format === 'string' ? outputInput.format : baseOutput.format
  if (format !== 'text' && format !== 'markdown' && format !== 'json') format = 'markdown'
  let schema = Object.hasOwn(outputInput, 'schema') ? outputInput.schema : baseOutput.schema
  if (format !== 'json') schema = null
  else if (schema === null || schema === undefined) schema = { type: 'object', properties: {}, additionalProperties: true }
  return {
    id: unique,
    name: typeof input.name === 'string' && input.name.trim() !== '' ? input.name : base?.name ?? `Agent ${index + 1}`,
    readme: typeof input.readme === 'string' ? input.readme : base?.readme ?? '',
    permissions: input.permissions !== null && typeof input.permissions === 'object' ? input.permissions : base?.permissions ?? { mode: 'all', tools: [] },
    output: { format, schema },
    ...(templateId === undefined ? {} : { template: templateId }),
    position: input.position !== null && typeof input.position === 'object'
      ? input.position
      : { x: 120 + (index % 3) * 300, y: 120 + Math.floor(index / 3) * 190 },
  }
}

/**
 * Create or update a draft flow from a model-authored composition. The write is
 * always a draft: approval is the human's action in the editor, never the model's.
 */
function designFlow(root, args) {
  const input = args !== null && typeof args === 'object' ? args : {}
  const rawAgents = Array.isArray(input.agents) ? input.agents : []
  if (rawAgents.length === 0) throw new FlowError('invalid-flow', 'flow_design needs at least one agent')
  const templateById = new Map(listTemplates(root).map(template => [template.id, template]))
  const usedIds = new Set()
  const agents = rawAgents.map((raw, index) => designAgent(root, raw, index, templateById, usedIds))
  let name = textOf(input.name, 120).trim()
  if (name === '') name = 'Designed flow'
  let id = typeof input.flow_id === 'string' ? input.flow_id : ''
  if (id === '') {
    for (;;) {
      id = `${slugify(name)}-${randomUUID().slice(0, 4)}`
      if (!existsSync(join(root, id))) break
    }
  } else if (!FLOW_ID_RE.test(id)) {
    throw new FlowError('invalid-id', `invalid flow id "${id}"`)
  } else if (!existsSync(join(root, id))) {
    throw new FlowError('not-found', `flow "${id}" does not exist; omit flow_id to create a new flow`)
  }
  const saved = writeFlow(root, {
    schemaVersion: FLOW_SCHEMA_VERSION,
    id,
    name,
    description: typeof input.description === 'string' ? input.description : '',
    brief: typeof input.brief === 'string' ? input.brief : '',
    execution: input.execution === 'subagent' ? 'subagent' : 'session',
    concurrency: input.concurrency,
    agents,
    extraFolders: Array.isArray(input.extra_folders) ? input.extra_folders : [],
    edges: Array.isArray(input.edges) ? input.edges : [],
  })
  const summary = [
    `Draft flow "${saved.flow.name}" saved (\`${saved.flow.id}\`) at ${saved.dir}.`,
    `Nodes (${saved.flow.agents.length}): ${saved.flow.agents.map(agent => `${agent.name} [${agent.id}]`).join(', ')}.`,
    `Extra folders (${saved.flow.extraFolders.length}): ${saved.flow.extraFolders.length === 0 ? '(none)' : saved.flow.extraFolders.map(folder => `${folder.path} (${folder.mode})`).join(', ')}.`,
    `Connections (${saved.flow.edges.length}): ${saved.flow.edges.length === 0 ? '(none, all parallel)' : saved.flow.edges.map(edge => `${edge.from}→${edge.to} (${edge.feed}${edge.wait === false ? ', non-blocking' : ', blocking'})`).join(', ')}.`,
    'Review status: draft. Do NOT run it yet.',
    'Ask the user to open Agent Flow Studio (left sidebar), select this flow, review or edit it, and press Approve. After the user confirms approval, call flow_run.',
  ].join('\n')
  return {
    flow_id: saved.flow.id,
    name: saved.flow.name,
    status: 'draft',
    review: saved.flow.review.status,
    directory: saved.dir,
    agent_count: saved.flow.agents.length,
    edge_count: saved.flow.edges.length,
    summary,
  }
}

function designFlowTool(root) {
  return {
    name: DESIGN_TOOL,
    description:
      'Create or update an Agent Flow Studio flow as a DRAFT for human review. Compose agent nodes from saved templates (call flow_templates first) and/or custom agents, connect them into a DAG, and save. Nodes run as independent sessions by default (they may spawn their own subagents); set execution "subagent" for one-shot child workers. '
      + 'Independent nodes run in parallel; by default a node starts only after every upstream node it is connected from finishes. Each agent needs a role README, tool permissions, and an output format; each edge chooses the feed mode (full, summary, structured, none) and may set wait=false to mark a non-blocking input (the node may start without it, and that output is omitted from its prompt). '
      + 'This tool never runs the flow and never approves it: the user reviews and approves it in Agent Flow Studio, and only then flow_run accepts it. Pass flow_id to update an existing draft.',
    parameters: {
      type: 'object',
      properties: {
        flow_id: { type: 'string', description: 'Existing flow id to update as a new draft. Omit to create a new flow.' },
        name: { type: 'string', description: 'Short flow name.' },
        description: { type: 'string', description: 'One-paragraph flow goal shown to every node.' },
        brief: { type: 'string', description: 'The original task brief (from the user README) pasted for every node, so the run keeps the full task context.' },
        execution: {
          type: 'string',
          enum: ['session', 'subagent'],
          description: 'How nodes run. "session" (default) makes each node an independent top-level Session that may spawn its own subagents; "subagent" makes each node a one-shot child of the calling session.',
        },
        concurrency: { type: 'integer', description: 'Maximum parallel nodes (1-8, default 4).' },
        agents: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              template: { type: 'string', description: 'Template id from flow_templates used as the base for this agent.' },
              id: { type: 'string', description: 'Node id, lower-case letters/digits/dashes; derived from the template when omitted.' },
              name: { type: 'string', description: 'Display name; defaults to the template name.' },
              readme: { type: 'string', description: 'Role README. Defaults to the template README; override it to specialise the agent for this task.' },
              permissions: {
                type: 'object',
                description: 'Capability mode is preferred: mode "capability" plus the capabilities the agent needs (read/write/execute/network/delegate/plan/present). "all" grants everything; "allow"/"deny" use raw tool names.',
                properties: {
                  mode: { type: 'string', enum: ['all', 'capability', 'allow', 'deny'] },
                  tools: { type: 'array', items: { type: 'string' } },
                  capabilities: { type: 'array', items: { type: 'string', enum: ['read', 'write', 'execute', 'network', 'delegate', 'plan', 'present'] } },
                },
                required: ['mode'],
                additionalProperties: false,
              },
              output: {
                type: 'object',
                properties: {
                  format: { type: 'string', enum: ['text', 'markdown', 'json'] },
                  schema: { type: 'object', additionalProperties: true },
                },
                required: ['format'],
                additionalProperties: false,
              },
              position: {
                type: 'object',
                properties: { x: { type: 'number' }, y: { type: 'number' } },
                required: ['x', 'y'],
                additionalProperties: false,
              },
            },
            additionalProperties: false,
          },
        },
        extra_folders: {
          type: 'array',
          description: 'Folders outside the project every node may use.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Absolute folder path.' },
              mode: { type: 'string', enum: ['read', 'write'], description: 'read (default) or write access.' },
            },
            required: ['path'],
            additionalProperties: false,
          },
        },
        edges: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              from: { type: 'string' },
              to: { type: 'string' },
              feed: { type: 'string', enum: ['full', 'summary', 'structured', 'none'] },
              wait: { type: 'boolean', description: 'Wait for this upstream before the downstream node starts (default true). Set false for a non-blocking input.' },
            },
            required: ['from', 'to'],
            additionalProperties: false,
          },
        },
      },
      required: ['name', 'agents'],
      additionalProperties: false,
    },
    output: {
      schema: FLOW_DESIGN_OUTPUT_SCHEMA,
      render: (_args, value) => textResult(value.summary),
    },
    async execute(args) {
      return designFlow(root, args)
    },
  }
}

function listFlowsTool(root) {
  return {
    name: LIST_TOOL,
    description:
      'List the agent flows saved by Agent Flow Studio. Use it to find the id of a flow before calling flow_run. '
      + 'Each row has the flow id, name, description, agent count, and the directory holding flow.json and one README.md per agent.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: FLOW_LIST_OUTPUT_SCHEMA,
      render: (_args, value) => textResult(value.summary),
    },
    async execute() {
      const flows = listFlows(root).map(flow => ({
        id: flow.id,
        name: flow.name,
        description: flow.description,
        agent_count: flow.agentCount,
        edge_count: flow.edgeCount,
        updated_at: flow.updatedAt,
        review: flow.review,
        dir: flow.dir,
      }))
      const summary = flows.length === 0
        ? `No saved agent flows yet under ${root}. Create one in Agent Flow Studio (left sidebar).`
        : [
          `${flows.length} saved agent flow(s) under ${root}:`,
          ...flows.map(flow => `- ${flow.name} (\`${flow.id}\`): ${flow.agent_count} agents, ${flow.edge_count} connections, review: ${flow.review} — ${flow.description === '' ? '(no description)' : flow.description}`),
        ].join('\n')
      return { flows, api_version: 2, summary }
    },
  }
}

function runFlowTool(options) {
  const { ctx, config, root, restrictions, restrictionWarnings, logger } = options
  return {
    name: RUN_TOOL,
    description:
      'Run one saved Agent Flow Studio flow as a DAG of agents and return a per-node report. '
      + 'Each node runs as an independent Session (default, may spawn its own subagents) or as a one-shot subagent, per the flow execution setting. '
      + 'Independent agents run in parallel; an agent starts only after every upstream agent it is connected from finishes. '
      + 'Each agent runs from its own README and tool permissions, and each connection decides what upstream output reaches it. '
      + 'A flow must be APPROVED by the human in Agent Flow Studio before it can run: drafts are refused. '
      + 'Call flow_list first when the flow id is unknown. Runs are saved under the flow directory; the flow keeps its own output formats, so this tool returns only the run report.',
    parameters: {
      type: 'object',
      properties: {
        flow_id: {
          type: 'string',
          description: 'Flow id as listed by flow_list, for example "content-review-a1b2".',
        },
      },
      required: ['flow_id'],
      additionalProperties: false,
    },
    output: {
      schema: FLOW_RUN_OUTPUT_SCHEMA,
      render: (_args, value) => textResult(value.summary),
    },
    async execute(args, exec) {
      const parent = exec.agent
      if (parent === undefined) throw new FlowError('no-agent', 'flow_run requires a calling agent')
      const flowId = typeof args === 'object' && args !== null && typeof args.flow_id === 'string' ? args.flow_id : ''
      if (flowId === '') throw new FlowError('invalid-id', 'flow_id is required')
      // Human approval gate: a draft is a proposal, not a runnable flow.
      const { flow } = readFlowFile(root, flowId)
      if (flow.review.status !== REVIEW_APPROVED) {
        throw new FlowError(
          'not-approved',
          `flow "${flowId}" is a draft and is not approved yet. Ask the user to open Agent Flow Studio, review or edit it, and press Approve; then call flow_run again.`,
        )
      }
      const knownTools = new Set(listToolCatalog(ctx).map(tool => tool.name))
      const value = await executeFlow({
        ctx, config, root, flowId, parent, signal: exec.signal, logger,
        knownTools, restrictions, restrictionWarnings,
      })
      return value
    },
  }
}

/* -------------------------------------------------------------------- http -- */

function writeJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

function writeFail(res, status, code, message) {
  writeJson(res, status, { ok: false, error: { code, message } })
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    const buffer = typeof chunk === 'string' ? Buffer.from(chunk) : chunk
    size += buffer.length
    if (size > API_BODY_LIMIT) throw new FlowError('body-too-large', `request body exceeds ${API_BODY_LIMIT} bytes`)
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const text = Buffer.concat(chunks).toString('utf8')
  if (text.trim() === '') return {}
  const parsed = JSON.parse(text)
  return parsed !== null && typeof parsed === 'object' ? parsed : {}
}

function requireId(payload) {
  const id = payload !== null && typeof payload === 'object' && typeof payload.id === 'string' ? payload.id : ''
  if (!FLOW_ID_RE.test(id)) throw new FlowError('invalid-id', `invalid flow id "${id}"`)
  return id
}

function apiHandlers(ctx, root) {
  return {
    async meta() {
      const catalog = editorToolCatalog(ctx)
      return { root, schemaVersion: FLOW_SCHEMA_VERSION, plugin: NS, tools: catalog.tools, toolSource: catalog.source }
    },
    async list() {
      return { root, flows: listFlows(root) }
    },
    async get(payload) {
      const id = requireId(payload)
      const { flow, dir } = readFlowFile(root, id)
      const readmePaths = {}
      for (const agent of flow.agents) readmePaths[agent.id] = readmePath(dir, agent.id)
      return { flow, directory: dir, readmePaths, runs: listRuns(dir) }
    },
    async save(payload) {
      if (payload === null || typeof payload !== 'object' || payload.flow === null || typeof payload.flow !== 'object') {
        throw new FlowError('invalid-flow', 'save needs a flow object')
      }
      const saved = writeFlow(root, payload.flow)
      return { flow: saved.flow, directory: saved.dir, readmePaths: saved.readmePaths }
    },
    async create(payload) {
      const name = payload !== null && typeof payload === 'object' ? payload.name : undefined
      const saved = createFlow(root, name)
      return { flow: saved.flow, directory: saved.dir, readmePaths: saved.readmePaths }
    },
    async delete(payload) {
      return deleteFlow(root, requireId(payload))
    },
    async templates() {
      return { templates: listTemplates(root) }
    },
    async templateSave(payload) {
      if (payload === null || typeof payload !== 'object' || payload.template === null || typeof payload.template !== 'object') {
        throw new FlowError('invalid-template', 'templateSave needs a template object')
      }
      return { template: saveTemplate(root, payload.template) }
    },
    async templateDelete(payload) {
      const id = payload !== null && typeof payload === 'object' && typeof payload.id === 'string' ? payload.id : ''
      if (!TEMPLATE_ID_RE.test(id)) throw new FlowError('invalid-template', `invalid template id "${id}"`)
      return deleteTemplate(root, id)
    },
    async approve(payload) {
      const id = requireId(payload)
      const { flow } = readFlowFile(root, id)
      const saved = writeFlow(root, flow, { approve: true })
      return { flow: saved.flow, directory: saved.dir, readmePaths: saved.readmePaths }
    },
    async runs(payload) {
      const id = requireId(payload)
      const dir = flowDir(root, id)
      if (!existsSync(join(dir, FLOW_FILE))) throw new FlowError('not-found', `flow "${id}" was not found`)
      return { runs: listRuns(dir) }
    },
  }
}

/* ------------------------------------------------------------------- apply -- */

export function apply(ctx, config) {
  const root = resolveRoot(config)
  ensureRoot(root)
  seedTemplates(root)
  // Replace the previous single "Agent Flow 会话" folder layout with per-run
  // folders; drop the old workspace and its (test-layout) Session logs.
  void cleanupLegacyGroupWorkspace(ctx, config, ctx.logger).catch(() => {})
  void cleanupEmptyRunWorkspaces(ctx, ctx.logger).catch(() => {})
  // The Workspace registry may still be initializing during apply; retry once
  // after boot so empty run folders left by deleted Sessions disappear.
  const deferredCleanup = setTimeout(() => {
    void cleanupEmptyRunWorkspaces(ctx, ctx.logger).catch(() => {})
  }, 3000)
  ctx.effect(() => () => clearTimeout(deferredCleanup), 'agent-flow-studio: deferred run-folder cleanup')
  const logger = ctx.logger
  /** childId -> tool filter installed when that child is announced. */
  const restrictions = new Map()
  /** childId -> restriction installation warning, reported in the node record. */
  const restrictionWarnings = new Map()

  // Per-node tool permissions. The child is announced (`agent/created`) before
  // it processes its first prompt, and the reserved child id tells this listener
  // which pending node it belongs to. `global: true` receives the event
  // regardless of the emitting agent scope.
  ctx.effect(() => {
    const off = ctx.on('agent/created', (payload) => {
      const agent = payload !== null && typeof payload === 'object' ? payload.agent : undefined
      if (agent === undefined || typeof agent.id !== 'string') return
      const entry = restrictions.get(agent.id)
      if (entry === undefined) return
      installPermissionGuards(agent.ctx.tools, entry, agent.id, restrictionWarnings, logger)
      applyPermissionPreset(ctx, agent.session, entry.permissionPreset, logger)
      applyFolderAccess(ctx, agent.session, entry.folderAccess)
    }, { global: true })
    return off
  }, 'agent-flow-studio: per-node tool permissions')

  // Browser API.
  const api = apiHandlers(ctx, root)
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: API_PREFIX,
    handler: async (req, res) => {
      if (ctx.connection.requestRejection(req) !== undefined) {
        writeFail(res, 403, 'forbidden', 'forbidden')
        return
      }
      if (req.method !== 'POST') {
        writeFail(res, 405, 'method-not-allowed', 'POST required')
        return
      }
      const pathname = new URL(req.url ?? '/', 'http://dsh.internal').pathname
      const method = pathname.startsWith(`${API_PREFIX}/`) ? pathname.slice(API_PREFIX.length + 1) : undefined
      const handler = method !== undefined && Object.hasOwn(api, method) ? api[method] : undefined
      if (typeof handler !== 'function') {
        writeFail(res, 404, 'not-found', `unknown method: ${String(method)}`)
        return
      }
      try {
        const payload = await readJsonBody(req)
        const value = await handler(payload)
        writeJson(res, 200, { ok: true, value })
      } catch (error) {
        const code = error instanceof FlowError ? error.code : 'bad-request'
        const message = error instanceof Error ? error.message : String(error)
        writeFail(res, 400, code, message)
      }
    },
  }), 'agent-flow-studio: api route')

  // Model-facing tools.
  ctx.effect(() => {
    const disposers = [
      ctx.tools.register(listFlowsTool(root)),
      ctx.tools.register(templatesTool(root)),
      ctx.tools.register(designFlowTool(root)),
      ctx.tools.register(runFlowTool({ ctx, config, root, restrictions, restrictionWarnings, logger })),
    ]
    return () => {
      for (const dispose of disposers.reverse()) dispose()
    }
  }, 'agent-flow-studio: model tools')
}

export {
  NS, API_PREFIX, RUN_TOOL, LIST_TOOL, TEMPLATES_TOOL, DESIGN_TOOL,
  normalizeFlow, writeFlow, readFlowFile, flowLayers, listFlows,
  listTemplates, saveTemplate, deleteTemplate, seedTemplates, designFlow,
}
