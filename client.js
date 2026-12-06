/**
 * Agent Flow Studio — browser half.
 *
 * A visual flow editor in the Web GUI:
 *
 * - A canvas of agent cards joined by arrows. Dragging a card moves it, the
 *   Connect tool adds an edge, and the arrow's midpoint states what the
 *   connection feeds downstream.
 * - An inspector that edits the selected agent: name, README (role
 *   instructions), tool permissions, output format (text/markdown/JSON with a
 *   schema), and one feed mode per incoming connection.
 * - Flow settings (name, description, parallel limit), the recent runs of the
 *   flow, and a Run button that starts a fresh Session whose agent calls the
 *   `flow_run` tool.
 *
 * The module registers a `main` panel and one `sidebar.panellist` entry; it
 * talks to the Host half through the same-origin `/agent-flow-studio/api`
 * route. Everything is plain React.createElement over theme tokens.
 */

window.__ModuleLoader__.load({
  id: '@local/agent-flow-studio',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback } = React

    const NS = 'agent-flow-studio'
    const PANEL_ID = 'agent-flow-studio'
    const API_PREFIX = 'agent-flow-studio/api'
    const LAST_FLOW_KEY = 'dsh.agentFlowStudio.lastFlow'
    const NODE_W = 224
    const NODE_H = 108
    const FEED_MODES = ['full', 'summary', 'structured', 'none']
    const FORMATS = ['markdown', 'text', 'json']
    const CAPABILITY_KEYS = ['read', 'write', 'execute', 'network', 'delegate', 'plan', 'present']
    const CAPABILITY_PRESETS = [
      { label: 'presetReadonly', caps: ['read'] },
      { label: 'presetReadNetwork', caps: ['read', 'network'] },
      { label: 'presetReadWrite', caps: ['read', 'write'] },
      { label: 'presetExecute', caps: ['read', 'write', 'execute'] },
      { label: 'presetFull', caps: ['read', 'write', 'execute', 'network', 'delegate', 'plan', 'present'] },
    ]

    function capabilityLabelKey(key) {
      return `capability${key.charAt(0).toUpperCase()}${key.slice(1)}`
    }

    function capabilityHintKey(key) {
      return `${capabilityLabelKey(key)}Hint`
    }

    /* -------------------------------------------------------------- locale -- */

    const en = {
      panel: 'Agent flows',
      title: 'Agent Flow Studio',
      subtitle: 'Design agent flows, then run them',
      newFlow: 'New flow',
      save: 'Save',
      saveShort: 'Save',
      run: 'Run',
      refresh: 'Refresh',
      flowSelect: 'Flow',
      addAgent: 'Add agent',
      connect: 'Connect',
      connectIdle: 'Connect',
      connectCancel: 'Cancel connect',
      connectHint: 'Click the source agent, then the target agent. Esc cancels.',
      connectPickSource: 'Connect: pick the source agent',
      connectPickTarget: 'Connect: pick the target agent',
      canvasHint: 'Drag cards to move them. Click a card or an arrow to edit it.',
      inspector: 'Inspector',
      flowSettings: 'Flow settings',
      nodeSettings: 'Agent',
      edgeSettings: 'Connection',
      name: 'Name',
      description: 'Description',
      concurrency: 'Parallel limit',
      concurrencyHint: 'How many agent nodes may run at the same time.',
      readme: 'README (role instructions)',
      readmeHint: 'Saved to agents/<id>/README.md and used as this agent\'s role instructions when the flow runs.',
      permissions: 'Tool permissions',
      permissionsAll: 'All tools',
      permissionsAllow: 'Allow list only',
      permissionsDeny: 'Deny list',
      permissionsHint: 'Listed tools are accepted and unlisted ones rejected when the agent calls them, including tools mounted by the agent preset. The spawned agent still sees the full tool catalog; unknown tool names are ignored.',
      filterTools: 'Filter tools',
      noTools: 'No tools loaded',
      output: 'Output format',
      outputText: 'Plain text',
      outputMarkdown: 'Markdown',
      outputJson: 'JSON (structured)',
      outputJsonHint: 'The agent must submit a JSON object through the structured_output tool. Supported schema keywords: type, properties, required, additionalProperties, items, enum, const, oneOf, title, description.',
      schema: 'JSON schema',
      schemaInvalid: 'Invalid schema: ',
      schemaObjectRoot: 'the schema root must be an object with "type": "object"',
      inputs: 'Incoming connections',
      noInputs: 'No upstream agent: this node starts in parallel with the others.',
      feed: 'Feed',
      feedFull: 'Full output',
      feedSummary: 'Short summary',
      feedStructured: 'Structured JSON',
      feedNone: 'Nothing (ordering only)',
      feedHint: 'What the upstream agent hands to this one.',
      waitForUpstream: 'Wait for this upstream before starting',
      extraFolders: 'Extra folders',
      extraFoldersEmpty: 'No extra folders. Nodes can already read and write the project folder.',
      folderPath: 'Folder path',
      folderAccess: 'Access',
      folderRead: 'Read only',
      folderWrite: 'Read + write',
      addFolder: 'Add folder',
      removeFolder: 'Remove folder',
      extraFoldersHint: 'Absolute folders outside the project that every node of this flow may use. The project folder is always read+write. When a read-only folder is configured, node sessions run in the workspace-write sandbox so the read-only restriction is enforced (project and write folders stay writable).',
      waitHint: 'Blocking inputs must finish before this node starts. Uncheck to let the node start without this output (it is then omitted from the prompt).',
      edgeNoWait: 'no-wait',
      deleteNode: 'Delete agent',
      deleteEdge: 'Delete connection',
      deleteFlow: 'Delete flow',
      confirmDeleteFlow: 'Click again to delete this flow',
      runs: 'Recent runs',
      noRuns: 'No runs yet. Press Run to start one in a new chat session.',
      runStarted: 'A new chat session opened with the run instruction in the composer — press Enter to start the flow.',
      runUnavailable: 'Creating a chat session is unavailable in this composition.',
      saved: 'Saved. README files written.',
      saveFailed: 'Save failed: ',
      loadFailed: 'Could not load flows: ',
      loading: 'Loading…',
      emptyTitle: 'No flows yet',
      emptyHint: 'Create the first flow: add agents, connect them, then run it.',
      unsaved: 'Unsaved changes',
      status: 'Status',
      store: 'Storage',
      storeHint: 'One folder per flow, one README per agent.',
      agentCount: 'agents',
      edgeCount: 'connections',
      runStatusCompleted: 'completed',
      runStatusFailed: 'failed',
      runStatusAborted: 'aborted',
      runStatusUnknown: 'unknown',
      readmeEmpty: 'Empty README — add the role instructions',
      toolsCount: 'tools',
      inputsCount: 'upstream',
      outputsCount: 'downstream',
      close: 'Close',
      allTools: 'All tools',
      selectedCount: 'selected',
      networkError: 'Cannot reach the Host; is DSH still running?',
      deselect: 'Back to flow settings',
      renameFlow: 'Flow name',
      startHere: 'starts in parallel',
      deleteNoUndo: 'The folder is moved to .trash on the Host.',
      discard: 'Discard changes',
      editReadmeFile: 'README file path',
      unsavedSwitch: 'Save the current flow before switching.',
      noFlows: 'No flow selected',
      connectExisting: 'These agents are already connected.',
      connectSelf: 'An agent cannot connect to itself.',
      connectCycle: 'That connection would create a cycle.',
      addedEdge: 'Connection added.',
      flowCreated: 'Flow created.',
      flowDeleted: 'Flow deleted.',
      copied: 'Copied.',
      autoSaved: 'Auto-saved.',
      autoSavedFailed: 'Auto-save failed: ',
      createFailed: 'Could not create the flow: ',
      deleteFailed: 'Could not delete the flow: ',
      loadErrorTitle: 'Could not load Agent Flow Studio',
      retry: 'Retry',
      restoreTitle: 'An unsaved draft was found for this flow.',
      restoreHint: 'It was backed up in this browser when the editor was closed or a save failed.',
      restore: 'Restore draft',
      discardDraft: 'Discard draft',
      confirmDeleteNode: 'Click again to delete this agent',
      remove: 'Remove',
      toolsUnavailable: 'No live chat session is open, so the tool catalog is unavailable. Open a chat once, then press Refresh.',
      unknownTools: 'Saved tools missing from the catalog',
      errNetwork: 'Cannot reach the Host; is DSH still running?',
      errBadResponse: 'The Host answered in an unexpected form. Is DSH up to date?',
      errGeneric: 'That request did not succeed. Try again.',
      edgeList: 'Connections',
      schemaBlocked: 'Fix the JSON schema of the selected agent before saving.',
      templates: 'Templates',
      flowTab: 'Flow',
      templatesTab: 'Templates',
      newTemplate: 'New template',
      noTemplates: 'No templates yet. Create a reusable specialist first.',
      templatesHint: 'Reusable specialists: role README, tool permissions, output format. Click one to edit it; add it to the current flow as an agent node.',
      addToFlow: 'Add to flow',
      addToFlowUnavailable: 'Open a flow first, then add this template as an agent node.',
      templateName: 'Template name',
      templateDescription: 'When to use this specialist',
      deleteTemplate: 'Delete template',
      confirmDeleteTemplate: 'Click again to delete this template',
      templateSaved: 'Template saved.',
      templateCreated: 'Template created.',
      templateDeleted: 'Template deleted.',
      templateSaveFailed: 'Template save failed: ',
      templateDeleteFailed: 'Template delete failed: ',
      templateTools: 'tools',
      templateOutput: 'output',
      reviewDraft: 'Draft — needs review',
      reviewApproved: 'Approved',
      approve: 'Approve',
      approveHint: 'Review the flow and its agents, then approve it. Only an approved flow can run.',
      flowApproved: 'Flow approved. Run is enabled.',
      needApproval: 'This flow is a draft. Review it and press Approve before running.',
      brief: 'Task brief',
      briefHint: 'The original task text (from the README). Every node receives it at run time.',
      addedTemplate: 'Template added as an agent node.',
      templatesCount: 'templates',
      permissionsCapability: 'Capability set',
      capabilitiesHint: 'Capabilities are enforced when the agent calls a tool: anything outside the selected set is rejected. The spawned agent still sees its full tool catalog.',
      capabilitiesCount: 'capabilities',
      capabilityRead: 'Read',
      capabilityReadHint: 'read files, glob/grep, read images',
      capabilityWrite: 'Write',
      capabilityWriteHint: 'write and edit files',
      capabilityExecute: 'Execute',
      capabilityExecuteHint: 'run shell commands (bash/pwsh)',
      capabilityNetwork: 'Network',
      capabilityNetworkHint: 'web search and fetch',
      capabilityDelegate: 'Delegate',
      capabilityDelegateHint: 'spawn and message subagents, use the Team task board',
      capabilityPlan: 'Plan',
      capabilityPlanHint: 'todos, goals, schedules',
      capabilityPresent: 'Present',
      capabilityPresentHint: 'deliver workspace files',
      presetReadonly: 'Read-only',
      presetReadNetwork: 'Read + web',
      presetReadWrite: 'Read + write',
      presetExecute: 'Read + write + run',
      presetFull: 'All capabilities',
      execution: 'Node execution',
      executionSession: 'Independent sessions',
      executionSubagent: 'One-shot subagents',
      badgeSession: 'independent session',
      badgeSubagent: 'subagent',
      executionHint: 'Independent sessions: each node is its own top-level Session with its own conversation and may spawn its own subagents (depth resets). One-shot subagents: each node is a child of the calling Session and cannot delegate further.',
    }

    const zh = {
      panel: 'Agent 流程',
      title: 'Agent Flow Studio',
      subtitle: '设计 agent 流程并直接运行',
      newFlow: '新建流程',
      save: '保存',
      saveShort: '保存',
      run: '运行',
      refresh: '刷新',
      flowSelect: '流程',
      addAgent: '添加 agent',
      connect: '连线',
      connectIdle: '连线',
      connectCancel: '取消连线',
      connectHint: '先点起点 agent，再点终点 agent；按 Esc 取消。',
      connectPickSource: '连线：请点击起点 agent',
      connectPickTarget: '连线：请点击终点 agent',
      canvasHint: '拖动卡片可以移动位置；点击卡片或箭头可以编辑。',
      inspector: '编辑器',
      flowSettings: '流程设置',
      nodeSettings: 'Agent',
      edgeSettings: '连接',
      name: '名称',
      description: '描述',
      concurrency: '并行上限',
      concurrencyHint: '同一层最多同时运行几个 agent。',
      readme: 'README（角色说明）',
      readmeHint: '保存时会写入 agents/<id>/README.md，运行时作为这个 agent 的角色说明。',
      permissions: '工具权限',
      permissionsAll: '全部工具',
      permissionsAllow: '仅白名单',
      permissionsDeny: '黑名单',
      permissionsHint: '白名单/黑名单在 agent 调用工具时强制生效（包括 agent 预设挂载的工具）；派生 agent 仍能看到完整工具目录，不存在的工具名会被忽略。',
      filterTools: '搜索工具',
      noTools: '未加载到工具',
      output: '输出格式',
      outputText: '纯文本',
      outputMarkdown: 'Markdown',
      outputJson: 'JSON（结构化）',
      outputJsonHint: 'agent 必须通过 structured_output 工具提交一个 JSON 对象。支持的 schema 关键字：type、properties、required、additionalProperties、items、enum、const、oneOf、title、description。',
      schema: 'JSON schema',
      schemaInvalid: 'schema 无效：',
      schemaObjectRoot: 'schema 根节点必须是 type 为 object 的对象',
      inputs: '上游连接',
      noInputs: '没有上游 agent：这个节点会和其他节点并行开始。',
      feed: '传递',
      feedFull: '完整产出',
      feedSummary: '简短摘要',
      feedStructured: '结构化 JSON',
      feedNone: '不传内容（只表达顺序）',
      feedHint: '上游 agent 把什么交给这个节点。',
      waitForUpstream: '启动前等待此上游完成',
      extraFolders: '额外文件夹',
      extraFoldersEmpty: '还没有额外文件夹。节点本身已经可以读写项目文件夹。',
      folderPath: '文件夹路径',
      folderAccess: '权限',
      folderRead: '只读',
      folderWrite: '读写',
      addFolder: '添加文件夹',
      removeFolder: '删除文件夹',
      extraFoldersHint: '项目文件夹以外、该 flow 所有节点都可用的绝对路径。项目文件夹始终读写。只要配置了「只读」文件夹，节点会话就使用 workspace-write 沙箱，只读限制会被强制执行（项目和读写文件夹仍可写）。',
      waitHint: '勾选时该上游必须先完成，本节点才启动。取消勾选则本节点可以先启动，该上游的输出不会出现在 prompt 里。',
      edgeNoWait: '不等待',
      deleteNode: '删除此 agent',
      deleteEdge: '删除此连接',
      deleteFlow: '删除流程',
      confirmDeleteFlow: '再点一次确认删除这个流程',
      runs: '最近运行',
      noRuns: '还没有运行记录。点“运行”会在新会话里启动一次。',
      runStarted: '已打开新会话，运行指令已填入输入框——按回车开始运行。',
      runUnavailable: '当前组合无法创建新会话。',
      saved: '已保存，README 文件已写入。',
      saveFailed: '保存失败：',
      loadFailed: '加载失败：',
      loading: '加载中…',
      emptyTitle: '还没有流程',
      emptyHint: '新建第一个流程：添加 agent、连线，然后运行。',
      unsaved: '有未保存修改',
      status: '状态',
      store: '存储位置',
      storeHint: '每个流程一个文件夹，每个 agent 一份 README。',
      agentCount: '个 agent',
      edgeCount: '条连接',
      runStatusCompleted: '完成',
      runStatusFailed: '失败',
      runStatusAborted: '已取消',
      runStatusUnknown: '未知',
      readmeEmpty: 'README 为空——补上角色说明',
      toolsCount: '个工具',
      inputsCount: '个上游',
      outputsCount: '个下游',
      close: '关闭',
      allTools: '全部工具',
      selectedCount: '已选',
      networkError: '连不上 Host，DSH 还在运行吗？',
      deselect: '返回流程设置',
      renameFlow: '流程名称',
      startHere: '并行开始',
      deleteNoUndo: '文件夹会被移到 Host 的 .trash 里。',
      discard: '放弃修改',
      editReadmeFile: 'README 文件路径',
      unsavedSwitch: '请先保存当前流程再切换。',
      noFlows: '未选择流程',
      connectExisting: '这两个 agent 已经连过了。',
      connectSelf: 'agent 不能连自己。',
      connectCycle: '这条连接会形成环。',
      addedEdge: '已添加连接。',
      flowCreated: '流程已创建。',
      flowDeleted: '流程已删除。',
      copied: '已复制。',
      autoSaved: '已自动保存。',
      autoSavedFailed: '自动保存失败：',
      createFailed: '新建流程失败：',
      deleteFailed: '删除流程失败：',
      loadErrorTitle: 'Agent Flow Studio 加载失败',
      retry: '重试',
      restoreTitle: '检测到这个流程有未保存的草稿。',
      restoreHint: '编辑器关闭或保存失败时，草稿备份在了当前浏览器里。',
      restore: '恢复草稿',
      discardDraft: '丢弃草稿',
      confirmDeleteNode: '再点一次确认删除此 agent',
      remove: '移除',
      toolsUnavailable: '当前没有打开的会话，工具目录暂不可用。打开一次对话后点刷新即可。',
      unknownTools: '以下已保存的工具不在当前目录中',
      errNetwork: '连不上 Host，DSH 还在运行吗？',
      errBadResponse: 'Host 返回了无法识别的结果，DSH 版本是否匹配？',
      errGeneric: '这次请求没有成功，请再试一次。',
      edgeList: '连接',
      schemaBlocked: '请先修正所选 agent 的 JSON schema 再保存。',
      templates: '模板',
      flowTab: '流程',
      templatesTab: '模板',
      newTemplate: '新建模板',
      noTemplates: '还没有模板。先建一个可复用的专家模板。',
      templatesHint: '可复用专家：角色 README、工具权限、输出格式。点卡片编辑；也可以直接加成当前流程的节点。',
      addToFlow: '加入流程',
      addToFlowUnavailable: '先打开一个流程，再把这个模板加成节点。',
      templateName: '模板名称',
      templateDescription: '这个专家什么时候用',
      deleteTemplate: '删除模板',
      confirmDeleteTemplate: '再点一次确认删除这个模板',
      templateSaved: '模板已保存。',
      templateCreated: '模板已创建。',
      templateDeleted: '模板已删除。',
      templateSaveFailed: '模板保存失败：',
      templateDeleteFailed: '模板删除失败：',
      templateTools: '个工具',
      templateOutput: '输出',
      reviewDraft: '草稿 · 待审查',
      reviewApproved: '已批准',
      approve: '批准',
      approveHint: '先检查流程和每个 agent，再批准。只有已批准的流程才能运行。',
      flowApproved: '流程已批准，可以运行了。',
      needApproval: '这个流程还是草稿。先审查并点“批准”，再运行。',
      brief: '任务说明（brief）',
      briefHint: '来自 README 的原始任务文本，运行时每个节点都会收到它。',
      addedTemplate: '模板已作为节点加入流程。',
      templatesCount: '个模板',
      permissionsCapability: '能力组合',
      capabilitiesHint: '能力在 agent 调用工具时强制执行：不在所选能力内的调用会被拒绝。派生 agent 仍能看到完整工具目录。',
      capabilitiesCount: '项能力',
      capabilityRead: '读取',
      capabilityReadHint: '读文件、glob/grep、看图',
      capabilityWrite: '写入',
      capabilityWriteHint: '写文件、改文件',
      capabilityExecute: '执行',
      capabilityExecuteHint: '运行 shell 命令（bash/pwsh）',
      capabilityNetwork: '联网',
      capabilityNetworkHint: '网页搜索与抓取',
      capabilityDelegate: '派生',
      capabilityDelegateHint: '创建/联系子 agent、使用 Team 任务板',
      capabilityPlan: '计划',
      capabilityPlanHint: '待办、目标、定时任务',
      capabilityPresent: '交付',
      capabilityPresentHint: '交付工作区文件',
      presetReadonly: '只读',
      presetReadNetwork: '只读 + 联网',
      presetReadWrite: '只读 + 写入',
      presetExecute: '读写 + 执行',
      presetFull: '全部能力',
      execution: '节点执行方式',
      executionSession: '独立会话',
      executionSubagent: '一次性子 agent',
      badgeSession: '独立会话',
      badgeSubagent: '子 agent',
      executionHint: '独立会话：每个节点是独立的顶层 Session，有自己的对话，并且可以自己再派生 subagent（深度重置）。一次性子 agent：节点是调用会话的子 agent，不能再往下派生。',
    }

    /* ----------------------------------------------------------------- css -- */

    const CSS = `
.afs-root {
  --afs-node-w: ${NODE_W}px;
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  width: 100%;
  height: 100%;
  min-height: 0;
  padding-top: var(--dsh-frame-top-clearance, 48px);
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base, var(--dsw-alias-bg-layer-1));
  font-size: 14px;
  line-height: 1.5;
}
.afs-toolbar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 12px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.afs-brand { display: flex; align-items: center; gap: 8px; margin-right: 8px; font-weight: 600; font-size: 14px; }
.afs-brand-mark { display: inline-flex; color: var(--dsw-alias-brand-primary); }
.afs-select, .afs-input, .afs-textarea {
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  padding: 6px 9px;
  font: inherit;
  min-height: 30px;
}
.afs-textarea { resize: vertical; width: 100%; font-family: var(--dsw-font-mono, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)); font-size: 12px; line-height: 1.55; }
.afs-input { width: 100%; }
.afs-select { cursor: pointer; }
.afs-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  border-radius: 8px;
  padding: 6px 12px;
  min-height: 30px;
  font: inherit;
  cursor: pointer;
}
.afs-btn:hover { background: var(--dsw-alias-bg-layer-3); }
.afs-btn:focus-visible, .afs-select:focus-visible, .afs-input:focus-visible, .afs-textarea:focus-visible, .afs-node:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color);
  outline-offset: 1px;
}
.afs-btn[disabled] { opacity: .5; cursor: default; }
.afs-btn.primary { border-color: var(--dsw-alias-brand-primary); color: var(--dsw-alias-brand-primary); }
.afs-btn.danger { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.afs-btn.ghost { border-color: transparent; background: transparent; }
.afs-btn.ghost:hover { background: var(--dsw-alias-bg-layer-3); }
.afs-toolbar .afs-spacer { flex: 1 1 auto; }
.afs-status { min-height: 18px; color: var(--dsw-alias-label-secondary); font-size: 12px; max-width: 46ch; }
.afs-status.error { color: var(--dsw-alias-state-error-primary); }
.afs-status.ok { color: var(--dsw-alias-state-success-primary); }
.afs-body { display: flex; flex: 1 1 auto; min-height: 0; }
.afs-canvas-wrap {
  position: relative;
  flex: 1 1 auto;
  min-width: 0;
  overflow: auto;
  background-color: var(--dsw-alias-bg-layer-1);
  background-image: radial-gradient(circle, var(--dsw-alias-border-l1) 1px, transparent 1px);
  background-size: 26px 26px;
}
.afs-canvas { position: relative; }
.afs-edges { position: absolute; inset: 0; overflow: visible; }
.afs-edge-hit { fill: none; stroke: transparent; stroke-width: 16px; cursor: pointer; }
.afs-edge-label { font-size: 10px; fill: var(--dsw-alias-label-tertiary); pointer-events: none; user-select: none; }
.afs-edge-label.selected { fill: var(--dsw-alias-brand-primary); }
.afs-node {
  position: absolute;
  width: var(--afs-node-w);
  box-sizing: border-box;
  background: var(--dsw-alias-bg-layer-2);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  padding: 10px 12px;
  cursor: grab;
  user-select: none;
  touch-action: none;
}
.afs-node:hover { border-color: var(--dsw-alias-border-l2); }
.afs-node.selected { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.afs-node.connecting-source { border-color: var(--dsw-alias-brand-primary); border-style: dashed; }
.afs-node.connecting-target:hover { border-color: var(--dsw-alias-brand-primary); }
.afs-node-head { display: flex; align-items: center; gap: 7px; }
.afs-node-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--dsw-alias-brand-primary); flex: none; }
.afs-node-name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }
.afs-node-id { font-size: 10px; color: var(--dsw-alias-label-tertiary); font-family: var(--dsw-font-mono); }
.afs-node-readme { margin-top: 5px; color: var(--dsw-alias-label-secondary); font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.afs-node-meta { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
.afs-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
}
.afs-badge.format-json { color: var(--dsw-alias-brand-primary); }
.afs-canvas-tools {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  padding: 9px 14px;
  border-top: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.afs-canvas-tools .afs-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; }
.afs-hint { color: var(--dsw-alias-label-tertiary); font-size: 11px; line-height: 1.5; }
.afs-inspector {
  flex: 0 0 372px;
  width: 372px;
  min-height: 0;
  overflow-y: auto;
  border-left: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  padding: 14px 16px 40px;
  box-sizing: border-box;
}
.afs-inspector-head { display: flex; align-items: center; gap: 8px; margin-bottom: 12px; }
.afs-inspector-title { font-size: 13px; font-weight: 600; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.afs-field { margin-bottom: 14px; }
.afs-label { display: block; margin-bottom: 5px; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.afs-row { display: flex; align-items: center; gap: 8px; }
.afs-row > * { min-width: 0; }
.afs-grow { flex: 1 1 auto; }
.afs-btn.small { padding: 3px 8px; min-height: 24px; font-size: 11px; }
.afs-tool-list { max-height: 210px; overflow-y: auto; border: 1px solid var(--dsw-alias-border-l1); border-radius: 8px; padding: 4px 6px; background: var(--dsw-alias-bg-layer-1); }
.afs-tool-row { display: flex; align-items: center; gap: 7px; padding: 2px 2px; font-size: 12px; }
.afs-tool-row input { accent-color: var(--dsw-alias-brand-primary); }
.afs-tool-name { font-family: var(--dsw-font-mono, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)); font-size: 11px; }
.afs-conn {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 8px;
  margin-bottom: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.afs-conn-head { display: flex; align-items: center; gap: 6px; font-size: 12px; margin-bottom: 6px; }
.afs-conn-from { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.afs-arrow { color: var(--dsw-alias-label-tertiary); }
.afs-stat-row { display: flex; gap: 14px; color: var(--dsw-alias-label-secondary); font-size: 12px; margin-bottom: 10px; }
.afs-stat strong { color: var(--dsw-alias-label-primary); font-weight: 600; }
.afs-code {
  font-family: var(--dsw-font-mono);
  font-size: 11px;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  padding: 7px 8px;
  word-break: break-all;
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsw-font-mono, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace));
}
.afs-run-row { display: flex; align-items: center; gap: 8px; padding: 5px 0; border-bottom: 1px solid var(--dsw-alias-border-l1); font-size: 12px; }
.afs-run-row:last-child { border-bottom: 0; }
.afs-run-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--dsw-alias-label-tertiary); }
.afs-run-dot.completed { background: var(--dsw-alias-state-success-primary); }
.afs-run-dot.failed { background: var(--dsw-alias-state-error-primary); }
.afs-run-dot.aborted { background: var(--dsw-alias-label-tertiary); }
.afs-run-meta { color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.afs-run-time { color: var(--dsw-alias-label-tertiary); font-size: 11px; flex: none; }
.afs-empty { flex: 1 1 auto; display: flex; align-items: center; justify-content: center; padding: 40px; }
.afs-empty-card { max-width: 420px; text-align: center; }
.afs-empty-title { font-size: 16px; font-weight: 600; margin-bottom: 6px; }
.afs-banner {
  position: sticky;
  top: 10px;
  z-index: 3;
  margin: 10px auto 0;
  width: fit-content;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  white-space: nowrap;
}
.afs-restore {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 18px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
}
.afs-tabs { display: inline-flex; align-items: center; gap: 2px; padding: 2px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 9px; background: var(--dsw-alias-bg-layer-1); }
.afs-tab {
  border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; font-size: 13px; padding: 4px 10px; border-radius: 7px; cursor: pointer;
}
.afs-tab:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3); }
.afs-tab.active { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-3); font-weight: 600; }
.afs-tab:focus-visible { outline: 2px solid var(--dsw-focus-ring-color); outline-offset: 1px; }
.afs-review {
  display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
  font-size: 11px; border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary);
  white-space: nowrap;
}
.afs-review.approved { color: var(--dsw-alias-state-success-primary); border-color: var(--dsw-alias-state-success-primary); }
.afs-review.draft { color: var(--dsw-alias-state-error-primary); border-color: var(--dsw-alias-state-error-primary); }
.afs-templates-wrap { flex: 1 1 auto; min-width: 0; overflow: auto; padding: 16px 18px 40px; }
.afs-templates-hint { margin-bottom: 12px; max-width: 72ch; }
.afs-templates { display: grid; grid-template-columns: repeat(auto-fill, minmax(250px, 1fr)); gap: 12px; }
.afs-template-card {
  display: flex; flex-direction: column; gap: 6px;
  border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); padding: 12px; cursor: pointer;
}
.afs-template-card:hover { border-color: var(--dsw-alias-border-l2); }
.afs-template-card.selected { border-color: var(--dsw-alias-brand-primary); box-shadow: 0 0 0 1px var(--dsw-alias-brand-primary); }
.afs-template-card:focus-visible { outline: 2px solid var(--dsw-focus-ring-color); outline-offset: 1px; }
.afs-template-head { display: flex; align-items: center; gap: 7px; }
.afs-template-name { font-weight: 600; flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.afs-template-desc { color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.45; min-height: 2.9em; }
.afs-template-actions { display: flex; justify-content: flex-end; margin-top: 2px; }
.afs-restore-text { flex: 1 1 auto; min-width: 0; }
.afs-restore-text strong { font-size: 13px; font-weight: 600; }
.afs-restore-text .afs-hint { margin-top: 2px; }
.afs-preset-row { display: flex; flex-wrap: wrap; gap: 5px; margin-top: 8px; }
.afs-cap-list { margin-top: 8px; display: flex; flex-direction: column; gap: 4px; }
.afs-cap-row { display: flex; align-items: flex-start; gap: 7px; padding: 4px 6px; border-radius: 7px; }
.afs-cap-row:hover { background: var(--dsw-alias-bg-layer-1); }
.afs-cap-row input { margin-top: 3px; accent-color: var(--dsw-alias-brand-primary); }
.afs-cap-text { display: flex; flex-direction: column; gap: 1px; min-width: 0; }
.afs-cap-label { font-size: 12px; }
.afs-tooltip {
  position: fixed;
  z-index: 40;
  max-width: 320px;
  padding: 8px 10px;
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-3);
  border: 1px solid var(--dsw-alias-border-l2);
  box-shadow: 0 6px 20px rgb(0 0 0 / 18%);
  pointer-events: none;
  font-size: 12px;
  line-height: 1.45;
}
.afs-tooltip-name { font-weight: 600; font-family: var(--dsw-font-mono, var(--ds-font-family-code, ui-monospace, Menlo, monospace)); margin-bottom: 3px; }
.afs-tooltip-desc { color: var(--dsw-alias-label-secondary); }
.afs-unknown-tool { gap: 4px; padding-right: 3px; }
.afs-chip-remove {
  border: 0;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  font: inherit;
  line-height: 1;
  cursor: pointer;
  padding: 1px 3px;
  border-radius: 4px;
}
.afs-chip-remove:hover { color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-bg-layer-2); }
.afs-chip-remove:focus-visible { outline: 2px solid var(--dsw-focus-ring-color); outline-offset: 1px; }

/* Narrow main column: the inspector yields width first, then stacks under the canvas. */
.afs-body { container-type: inline-size; }
@container (max-width: 900px) {
  .afs-inspector { flex-basis: 320px; width: 320px; padding-inline: 12px; }
}
@container (max-width: 720px) {
  .afs-body { flex-direction: column; }
  .afs-inspector {
    flex: 0 0 auto;
    width: 100%;
    max-height: 46vh;
    border-left: 0;
    border-top: 1px solid var(--dsw-alias-border-l1);
  }
  .afs-canvas-wrap { min-height: 260px; }
}
.afs-mono { font-family: var(--dsw-font-mono, var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)); font-size: 11px; color: var(--dsw-alias-label-tertiary); }
.afs-error-text { color: var(--dsw-alias-state-error-primary); font-size: 12px; margin-top: 4px; }
.afs-divider { height: 1px; background: var(--dsw-alias-border-l1); margin: 16px 0; }
`

    /* ----------------------------------------------------------------- api -- */

    function hostHttpBase() {
      const base = typeof document !== 'undefined' && typeof document.baseURI === 'string' ? document.baseURI : '/'
      try {
        const url = new URL(base)
        url.search = ''
        url.hash = ''
        if (!url.pathname.endsWith('/')) url.pathname = url.pathname.replace(/[^/]*$/, '')
        return url.toString()
      } catch {
        return '/'
      }
    }

    function apiFailure(code, detail) {
      const error = new Error(detail === '' ? code : detail)
      error.code = typeof code === 'string' ? code : ''
      error.detail = typeof detail === 'string' ? detail : ''
      return error
    }

    async function apiCall(method, payload) {
      let response
      try {
        response = await fetch(new URL(`${API_PREFIX}/${method}`, hostHttpBase()).toString(), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload ?? {}),
          credentials: 'same-origin',
        })
      } catch {
        throw apiFailure('network', '')
      }
      let body
      try {
        body = await response.json()
      } catch {
        throw apiFailure('bad-response', String(response.status))
      }
      if (body === null || typeof body !== 'object' || body.ok !== true) {
        const failure = body !== null && typeof body === 'object' && body.error !== null && typeof body.error === 'object' ? body.error : null
        throw apiFailure(failure !== null && typeof failure.code === 'string' ? failure.code : 'request-failed',
          failure !== null && typeof failure.message === 'string' ? failure.message : '')
      }
      return body.value
    }

    /* ------------------------------------------------------------- helpers -- */

    function clone(value) {
      return JSON.parse(JSON.stringify(value))
    }

    function formatRunTime(iso) {
      if (typeof iso !== 'string' || iso === '') return ''
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return ''
      return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    }

    function readmeSummary(agent) {
      const text = typeof agent.readme === 'string' ? agent.readme : ''
      for (const line of text.split('\n')) {
        const clean = line.replace(/^#+\s*/, '').replace(/<!--[\s\S]*?-->/g, '').trim()
        if (clean !== '') return clean.length > 46 ? `${clean.slice(0, 45)}…` : clean
      }
      return ''
    }

    function incomingEdges(flow, agentId) {
      return flow.edges.filter(edge => edge.to === agentId)
    }

    function outgoingEdges(flow, agentId) {
      return flow.edges.filter(edge => edge.from === agentId)
    }

    function wouldCycle(flow, from, to) {
      const next = new Map(flow.agents.map(agent => [agent.id, []]))
      for (const edge of flow.edges) next.get(edge.from)?.push(edge.to)
      if (next.has(from)) next.get(from).push(to)
      const seen = new Set()
      const stack = [to]
      while (stack.length > 0) {
        const id = stack.pop()
        if (id === from) return true
        if (seen.has(id)) continue
        seen.add(id)
        for (const child of next.get(id) ?? []) stack.push(child)
      }
      return false
    }

    function edgePath(source, target) {
      const x1 = source.position.x + NODE_W / 2
      const y1 = source.position.y + NODE_H
      const x2 = target.position.x + NODE_W / 2
      const y2 = target.position.y
      const lift = Math.max(36, Math.abs(y2 - y1) * 0.45)
      return `M ${x1} ${y1} C ${x1} ${y1 + lift}, ${x2} ${y2 - lift}, ${x2} ${y2}`
    }

    function canvasSize(flow) {
      let width = 1100
      let height = 640
      for (const agent of flow.agents) {
        width = Math.max(width, agent.position.x + NODE_W + 340)
        height = Math.max(height, agent.position.y + NODE_H + 220)
      }
      return { width, height }
    }

    function localGet(key) {
      try { return window.localStorage.getItem(key) } catch { return null }
    }

    function localSet(key, value) {
      try { window.localStorage.setItem(key, value) } catch { /* storage may be unavailable */ }
    }

    function localRemove(key) {
      try { window.localStorage.removeItem(key) } catch { /* storage may be unavailable */ }
    }

    function draftBackupKey(flowId) {
      return `dsh.agentFlowStudio.draft.${flowId}`
    }

    /** Crude but sufficient: keep the latest editor draft for crash/close recovery. */
    function writeDraftBackup(flow) {
      if (flow === null || typeof flow !== 'object' || typeof flow.id !== 'string') return
      try {
        window.localStorage.setItem(draftBackupKey(flow.id), JSON.stringify({ at: Date.now(), flow }))
      } catch { /* quota or storage unavailability must never break editing */ }
    }

    function readDraftBackup(flowId) {
      const raw = localGet(draftBackupKey(flowId))
      if (typeof raw !== 'string' || raw === '') return null
      try {
        const parsed = JSON.parse(raw)
        if (parsed === null || typeof parsed !== 'object' || parsed.flow === null || typeof parsed.flow !== 'object') return null
        if (parsed.flow.id !== flowId) return null
        return parsed
      } catch {
        return null
      }
    }

    function clearDraftBackup(flowId) {
      if (typeof flowId === 'string' && flowId !== '') localRemove(draftBackupKey(flowId))
    }

    /**
     * Turn a transport/API failure into a sentence a person can act on. The
     * host's own message is kept for business failures (invalid flow, cycle).
     */
    function friendlyError(tr, error) {
      if (error === null || error === undefined) return tr('errGeneric')
      const code = typeof error === 'object' && typeof error.code === 'string' ? error.code : ''
      const detail = typeof error === 'object' && typeof error.detail === 'string' ? error.detail : ''
      if (code === 'network' || code === 'bad-request-network') return tr('errNetwork')
      if (code === 'bad-response') return tr('errBadResponse')
      if (detail !== '') return detail
      if (code === '') return tr('errGeneric')
      return `${tr('errGeneric')} (${code})`
    }

    function isEditableTarget(target) {
      if (target === null || typeof target !== 'object') return false
      const tag = typeof target.tagName === 'string' ? target.tagName.toLowerCase() : ''
      return tag === 'input' || tag === 'textarea' || tag === 'select' || target.isContentEditable === true
    }

    function runStatusLabel(tr, status) {
      if (status === 'completed') return tr('runStatusCompleted')
      if (status === 'failed') return tr('runStatusFailed')
      if (status === 'aborted') return tr('runStatusAborted')
      return tr('runStatusUnknown')
    }

    /* -------------------------------------------------------------- icons -- */

    function FlowMark({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 24 24', fill: 'none',
        stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
        'aria-hidden': true, style: { display: 'block' },
      },
      h('path', { d: 'M8.6 10.6 15.4 7.3' }),
      h('path', { d: 'M8.6 13.4 15.4 16.7' }),
      h('circle', { cx: 6, cy: 12, r: 2.4 }),
      h('circle', { cx: 18, cy: 6, r: 2.4 }),
      h('circle', { cx: 18, cy: 18, r: 2.4 }))
    }

    /* ------------------------------------------------------- sidebar entry -- */

    function SidebarIcon({ size }) {
      const edge = typeof size === 'number' && size > 0 ? size : 18
      return h(FlowMark, { size: edge })
    }

    /* --------------------------------------------------------------- page -- */

    function StudioPage(props) {
      const tr = typeof props.t === 'function' ? props.t : (key) => key
      const openFlowChat = typeof props.openFlowChat === 'function' ? props.openFlowChat : undefined

      const [meta, setMeta] = useState(null)
      const [flows, setFlows] = useState([])
      const [draft, setDraft] = useState(null)
      const [dirty, setDirty] = useState(false)
      const [busy, setBusy] = useState('')
      const [status, setStatus] = useState({ kind: '', text: '' })
      const [selectedNodeId, setSelectedNodeId] = useState(null)
      const [selectedEdgeId, setSelectedEdgeId] = useState(null)
      const [connectMode, setConnectMode] = useState(false)
      const [connectFrom, setConnectFrom] = useState(null)
      const [runs, setRuns] = useState([])
      const [directory, setDirectory] = useState('')
      const [readmePaths, setReadmePaths] = useState({})
      const [toolFilter, setToolFilter] = useState('')
      const [schemaText, setSchemaText] = useState('')
      const [schemaIssue, setSchemaIssue] = useState(null)
      const [confirmDeleteFlow, setConfirmDeleteFlow] = useState(false)
      const [confirmDeleteNode, setConfirmDeleteNode] = useState(null)
      const [restorable, setRestorable] = useState(null)
      const [loadError, setLoadError] = useState('')
      const [loading, setLoading] = useState(true)
      const [view, setView] = useState('flow')
      const [templates, setTemplates] = useState([])
      const [selectedTemplateId, setSelectedTemplateId] = useState(null)
      const [templateDraft, setTemplateDraft] = useState(null)
      const [confirmDeleteTemplate, setConfirmDeleteTemplate] = useState(false)
      const [templateSchemaText, setTemplateSchemaText] = useState('')
      const [toolTip, setToolTip] = useState(null)

      const draftRef = useRef(null)
      draftRef.current = draft
      const selectionRef = useRef({ selectedNodeId, selectedEdgeId })
      selectionRef.current = { selectedNodeId, selectedEdgeId }
      const connectRef = useRef({ connectMode, connectFrom })
      connectRef.current = { connectMode, connectFrom }
      // Auto-save bookkeeping: a revision is bumped by every edit, so a save
      // response only clears `dirty` when nothing was typed while it was in flight.
      const revisionRef = useRef(0)
      const savingRef = useRef(false)
      const pendingSaveRef = useRef(false)
      const autoTimerRef = useRef(null)
      const persistRef = useRef(null)

      const say = (kind, text) => setStatus({ kind, text })

      const loadFlow = useCallback(async (id) => {
        if (typeof id !== 'string' || id === '') return
        setBusy('load')
        try {
          const value = await apiCall('get', { id })
          const backup = readDraftBackup(value.flow.id)
          // A load invalidates in-flight saves of the previous flow.
          revisionRef.current += 1
          setDraft(value.flow)
          setDirty(false)
          setSelectedNodeId(null)
          setSelectedEdgeId(null)
          setConnectMode(false)
          setConnectFrom(null)
          setConfirmDeleteFlow(false)
          setConfirmDeleteNode(null)
          setSchemaIssue(null)
          setRuns(Array.isArray(value.runs) ? value.runs : [])
          setDirectory(typeof value.directory === 'string' ? value.directory : '')
          setReadmePaths(value.readmePaths !== null && typeof value.readmePaths === 'object' ? value.readmePaths : {})
          setRestorable(backup !== null && JSON.stringify(backup.flow) !== JSON.stringify(value.flow) ? backup : null)
          localSet(LAST_FLOW_KEY, value.flow.id)
          setLoadError('')
          setStatus({ kind: '', text: '' })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('loadFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [tr])

      const refreshList = useCallback(async () => {
        const value = await apiCall('list')
        const list = Array.isArray(value.flows) ? value.flows : []
        setFlows(list)
        return list
      }, [])

      const refreshTemplates = useCallback(async () => {
        const value = await apiCall('templates')
        const rows = Array.isArray(value.templates) ? value.templates : []
        setTemplates(rows)
        return rows
      }, [])

      const loadFlowRef = useRef(loadFlow)
      loadFlowRef.current = loadFlow
      const trRef = useRef(tr)
      trRef.current = tr

      const bootstrap = useCallback(async () => {
        setLoading(true)
        setLoadError('')
        try {
          const [metaValue, list, templateList] = await Promise.all([apiCall('meta'), apiCall('list'), apiCall('templates')])
          setMeta(metaValue)
          setTemplates(Array.isArray(templateList.templates) ? templateList.templates : [])
          const rows = Array.isArray(list.flows) ? list.flows : []
          setFlows(rows)
          const last = localGet(LAST_FLOW_KEY)
          const chosen = rows.find(flow => flow.id === last) ?? rows[0]
          if (chosen !== undefined) await loadFlowRef.current(chosen.id)
        } catch (error) {
          setLoadError(friendlyError(trRef.current, error))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => {
        void bootstrap()
      }, [bootstrap])

      const commit = useCallback((mutator) => {
        revisionRef.current += 1
        setDraft((previous) => {
          if (previous === null) return previous
          const next = clone(previous)
          mutator(next)
          return next
        })
        setDirty(true)
        setStatus((previous) => (previous.kind === 'ok' ? { kind: '', text: '' } : previous))
        if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current)
        autoTimerRef.current = setTimeout(() => {
          autoTimerRef.current = null
          void persistRef.current?.({ silent: true })
        }, 1200)
      }, [])

      const selectedAgent = draft !== null && selectedNodeId !== null ? draft.agents.find(agent => agent.id === selectedNodeId) ?? null : null
      const selectedEdge = draft !== null && selectedEdgeId !== null ? draft.edges.find(edge => edge.id === selectedEdgeId) ?? null : null

      // Keep the JSON-schema editor in step with the selected node, and drop a
      // schema error that belongs to a node the user has left.
      useEffect(() => {
        setSchemaIssue((previous) => (previous !== null && previous.agentId !== selectedNodeId ? null : previous))
        if (selectedAgent !== null && selectedAgent.output.format === 'json') {
          const schema = selectedAgent.output.schema !== null && selectedAgent.output.schema !== undefined
            ? selectedAgent.output.schema
            : { type: 'object', properties: {}, additionalProperties: true }
          setSchemaText(JSON.stringify(schema, null, 2))
        }
      }, [selectedNodeId])

      /**
       * One save, shared by the Save button, auto-save, and save-before-run.
       * A stale response never clears `dirty` or replaces newer content.
       */
      const persist = useCallback(async (options = {}) => {
        const flow = draftRef.current
        if (flow === null) return false
        if (schemaIssue !== null) {
          if (options.silent !== true) say('error', tr('schemaBlocked'))
          return false
        }
        if (savingRef.current) {
          pendingSaveRef.current = true
          return false
        }
        savingRef.current = true
        const revision = revisionRef.current
        try {
          const value = await apiCall('save', { flow })
          setDirectory(typeof value.directory === 'string' ? value.directory : '')
          setReadmePaths(value.readmePaths !== null && typeof value.readmePaths === 'object' ? value.readmePaths : {})
          if (value.flow !== null && typeof value.flow === 'object' && value.flow.review !== null && typeof value.flow.review === 'object') {
            setDraft((previous) => previous !== null && previous.id === value.flow.id
              ? { ...previous, review: value.flow.review }
              : previous)
          }
          if (revisionRef.current === revision) {
            setDirty(false)
            clearDraftBackup(flow.id)
            setRestorable(null)
            setStatus({ kind: 'ok', text: tr(options.silent === true ? 'autoSaved' : 'saved') })
          } else {
            // Edits landed while the request was in flight: keep dirty and save again.
            pendingSaveRef.current = true
          }
          return value
        } catch (error) {
          setStatus({
            kind: 'error',
            text: `${tr(options.silent === true ? 'autoSavedFailed' : 'saveFailed')}${friendlyError(tr, error)}`,
          })
          return false
        } finally {
          savingRef.current = false
          if (pendingSaveRef.current) {
            pendingSaveRef.current = false
            if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current)
            autoTimerRef.current = setTimeout(() => {
              autoTimerRef.current = null
              void persistRef.current?.({ silent: true })
            }, 60)
          }
        }
      }, [schemaIssue, tr])
      persistRef.current = persist

      // Persist the in-memory draft so a reload, panel switch, or crash can offer it back.
      useEffect(() => {
        if (draft === null) return undefined
        const timer = setTimeout(() => writeDraftBackup(draft), 300)
        return () => clearTimeout(timer)
      }, [draft])

      // Leaving the panel with a pending auto-save timer must not throw after unmount.
      useEffect(() => () => {
        if (autoTimerRef.current !== null) clearTimeout(autoTimerRef.current)
        autoTimerRef.current = null
      }, [])

      const saveCurrent = useCallback(async () => {
        if (autoTimerRef.current !== null) {
          clearTimeout(autoTimerRef.current)
          autoTimerRef.current = null
        }
        setBusy('save')
        try {
          const value = await persistRef.current?.({ silent: false })
          if (value === false || value === undefined) return false
          try {
            await refreshList()
          } catch {
            // The flow is saved; a stale sidebar list must not read back as a save failure.
          }
          return value
        } finally {
          setBusy('')
        }
      }, [refreshList])

      const createFlow = useCallback(async () => {
        if (dirty && !(await saveCurrent())) return
        setBusy('create')
        try {
          const value = await apiCall('create', { name: '' })
          await refreshList()
          await loadFlow(value.flow.id)
          setStatus({ kind: 'ok', text: tr('flowCreated') })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('createFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [dirty, loadFlow, refreshList, saveCurrent, tr])

      const switchFlow = useCallback(async (id) => {
        if (id === (draft === null ? '' : draft.id)) return
        if (dirty && !(await saveCurrent())) return
        await loadFlow(id)
      }, [dirty, draft, loadFlow, saveCurrent])

      const deleteFlow = useCallback(async () => {
        if (draft === null) return
        if (!confirmDeleteFlow) {
          setConfirmDeleteFlow(true)
          return
        }
        setBusy('delete')
        try {
          const deletedId = draft.id
          await apiCall('delete', { id: deletedId })
          clearDraftBackup(deletedId)
          setConfirmDeleteFlow(false)
          const list = await refreshList()
          if (Array.isArray(list) && list.length > 0) await loadFlow(list[0].id)
          else {
            setDraft(null)
            setDirty(false)
            setDirectory('')
            setReadmePaths({})
            setRuns([])
          }
          setStatus({ kind: 'ok', text: tr('flowDeleted') })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('deleteFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [confirmDeleteFlow, draft, loadFlow, refreshList, tr])

      const refreshActive = useCallback(async () => {
        if (draft === null) {
          await bootstrap()
          return
        }
        // Reloading replaces the canvas, so unsaved edits are saved first; a
        // failed save keeps the current draft instead of discarding it.
        if (dirty && !(await saveCurrent())) return
        try {
          const metaValue = await apiCall('meta')
          setMeta(metaValue)
        } catch {
          // Keep the previous tool catalog when metadata is unreachable.
        }
        await loadFlow(draft.id)
      }, [bootstrap, dirty, draft, loadFlow, saveCurrent])

      const restoreDraft = useCallback(() => {
        const backup = restorable
        if (backup === null) return
        revisionRef.current += 1
        setDraft(backup.flow)
        setDirty(true)
        setRestorable(null)
        setStatus({ kind: '', text: tr('unsaved') })
      }, [restorable, tr])

      const discardDraft = useCallback(() => {
        if (draft !== null) clearDraftBackup(draft.id)
        setRestorable(null)
      }, [draft, restorable])

      const pickConnect = useCallback((agent) => {
        const { connectMode: connecting, connectFrom: from } = connectRef.current
        if (!connecting && from === null) return false
        if (from === null) {
          setConnectFrom(agent.id)
          return true
        }
        if (from === agent.id) {
          setConnectFrom(null)
          return true
        }
        const flow = draftRef.current
        if (flow === null) return true
        if (flow.edges.some(edge => edge.from === from && edge.to === agent.id)) {
          say('error', tr('connectExisting'))
          return true
        }
        if (wouldCycle(flow, from, agent.id)) {
          say('error', tr('connectCycle'))
          return true
        }
        const edge = { id: `edge-${flow.edges.length + 1}-${from}-${agent.id}`.slice(0, 60), from, to: agent.id, feed: 'full', wait: true }
        commit((next) => { next.edges.push(edge) })
        setConnectFrom(null)
        setConnectMode(false)
        setSelectedEdgeId(edge.id)
        setSelectedNodeId(null)
        say('ok', tr('addedEdge'))
        return true
      }, [commit, tr])

      // Drag a node card; listeners live for exactly one pointer gesture.
      // Drag a node card; listeners live for exactly one pointer gesture.
      const startNodeDrag = useCallback((event, agent) => {
        if (event.button !== 0) return
        event.stopPropagation()
        if (pickConnect(agent)) return
        setSelectedNodeId(agent.id)
        setSelectedEdgeId(null)
        setConfirmDeleteNode(null)
        const pointer = { x: event.clientX, y: event.clientY }
        let moved = false
        const onMove = (moveEvent) => {
          const dx = moveEvent.clientX - pointer.x
          const dy = moveEvent.clientY - pointer.y
          if (!moved && Math.abs(dx) + Math.abs(dy) < 4) return
          moved = true
          revisionRef.current += 1
          setDraft((previous) => {
            if (previous === null) return previous
            const next = clone(previous)
            const target = next.agents.find(item => item.id === agent.id)
            if (target === undefined) return previous
            target.position.x = Math.max(0, target.position.x + dx)
            target.position.y = Math.max(0, target.position.y + dy)
            return next
          })
          pointer.x = moveEvent.clientX
          pointer.y = moveEvent.clientY
          setDirty(true)
        }
        const onUp = () => {
          window.removeEventListener('pointermove', onMove)
          window.removeEventListener('pointerup', onUp)
        }
        window.addEventListener('pointermove', onMove)
        window.addEventListener('pointerup', onUp)
      }, [pickConnect])

      const addAgent = useCallback(() => {
        const current = draftRef.current
        if (current === null) return
        const index = current.agents.length
        let counter = index + 1
        let id = `agent-${counter}`
        while (current.agents.some(agent => agent.id === id)) {
          counter += 1
          id = `agent-${counter}`
        }
        const agent = {
          id,
          name: `Agent ${counter}`,
          readme: '',
          permissions: { mode: 'all', tools: [] },
          output: { format: 'markdown', schema: null },
          position: { x: 120 + (index % 3) * 272, y: 120 + Math.floor(index / 3) * 168 },
        }
        setDraft((previous) => {
          if (previous === null) return previous
          const next = clone(previous)
          next.agents.push(clone(agent))
          return next
        })
        revisionRef.current += 1
        setDirty(true)
        setSelectedNodeId(id)
        setSelectedEdgeId(null)
        setConfirmDeleteNode(null)
      }, [])

      const patchAgent = useCallback((agentId, updater) => {
        commit((next) => {
          const agent = next.agents.find(item => item.id === agentId)
          if (agent !== undefined) updater(agent, next)
        })
      }, [commit])

      const patchEdge = useCallback((edgeId, updater) => {
        commit((next) => {
          const edge = next.edges.find(item => item.id === edgeId)
          if (edge !== undefined) updater(edge, next)
        })
      }, [commit])

      const removeNode = useCallback((agentId) => {
        commit((next) => {
          next.agents = next.agents.filter(agent => agent.id !== agentId)
          next.edges = next.edges.filter(edge => edge.from !== agentId && edge.to !== agentId)
        })
        setSelectedNodeId(null)
      }, [commit])

      const removeEdge = useCallback((edgeId) => {
        commit((next) => { next.edges = next.edges.filter(edge => edge.id !== edgeId) })
        setSelectedEdgeId(null)
      }, [commit])

      const applySchema = useCallback((text) => {
        setSchemaText(text)
        if (selectedNodeId === null) return
        let parsed
        try {
          parsed = JSON.parse(text)
        } catch (error) {
          setSchemaIssue({ agentId: selectedNodeId, message: `${tr('schemaInvalid')}${error.message}` })
          return
        }
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.type !== 'object') {
          setSchemaIssue({ agentId: selectedNodeId, message: `${tr('schemaInvalid')}${tr('schemaObjectRoot')}` })
          return
        }
        setSchemaIssue(null)
        patchAgent(selectedNodeId, (agent) => { agent.output.schema = parsed })
      }, [patchAgent, selectedNodeId, tr])

      const runFlow = useCallback(async () => {
        if (draft === null) return
        let flow = draftRef.current
        if (dirty) {
          const saved = await saveCurrent()
          if (saved === false) return
          flow = saved.flow !== null && typeof saved.flow === 'object' ? saved.flow : flow
        }
        // A flow saved before the review gate existed carries no review field
        // and still counts as approved.
        const reviewState = flow === null || flow.review === null || typeof flow.review !== 'object'
          ? 'approved'
          : flow.review.status
        if (reviewState !== 'approved') {
          say('error', tr('needApproval'))
          return
        }
        if (openFlowChat === undefined) {
          say('error', tr('runUnavailable'))
          return
        }
        try {
          openFlowChat(flow)
          say('ok', tr('runStarted'))
        } catch (error) {
          say('error', `${tr('runUnavailable')} ${error instanceof Error ? error.message : ''}`)
        }
      }, [dirty, draft, openFlowChat, saveCurrent, tr])

      const approveFlow = useCallback(async () => {
        if (draft === null) return
        if (dirty) {
          const saved = await saveCurrent()
          if (saved === false) return
        }
        setBusy('approve')
        try {
          const targetId = draftRef.current === null ? draft.id : draftRef.current.id
          const value = await apiCall('approve', { id: targetId })
          setDraft(value.flow)
          setDirty(false)
          await refreshList()
          setStatus({ kind: 'ok', text: tr('flowApproved') })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('saveFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [dirty, draft, refreshList, saveCurrent, tr])

      const selectTemplate = useCallback((id) => {
        const found = templates.find(template => template.id === id)
        if (found === undefined) return
        setView('templates')
        setSelectedTemplateId(found.id)
        setTemplateDraft(clone(found))
        setConfirmDeleteTemplate(false)
        setTemplateSchemaText(found.output.format === 'json' && found.output.schema !== null ? JSON.stringify(found.output.schema, null, 2) : '')
        setSelectedNodeId(null)
        setSelectedEdgeId(null)
      }, [templates])

      const newTemplate = useCallback(() => {
        setView('templates')
        setSelectedTemplateId(null)
        setTemplateDraft({
          schemaVersion: 1,
          id: '',
          name: '',
          description: '',
          readme: '',
          permissions: { mode: 'allow', tools: [] },
          output: { format: 'markdown', schema: null },
        })
        setTemplateSchemaText('')
        setConfirmDeleteTemplate(false)
        setStatus({ kind: '', text: '' })
      }, [])

      const patchTemplateDraft = useCallback((updater) => {
        setTemplateDraft((previous) => {
          if (previous === null) return previous
          const next = clone(previous)
          updater(next)
          return next
        })
      }, [])

      const saveTemplateDraft = useCallback(async () => {
        if (templateDraft === null) return
        if (typeof templateDraft.name !== 'string' || templateDraft.name.trim() === '') {
          setStatus({ kind: 'error', text: `${tr('templateSaveFailed')}${tr('templateName')}` })
          return
        }
        setBusy('template')
        const creating = selectedTemplateId === null || selectedTemplateId === ''
        try {
          const value = await apiCall('templateSave', { template: templateDraft })
          setTemplateDraft(clone(value.template))
          setSelectedTemplateId(value.template.id)
          setTemplateSchemaText(value.template.output.format === 'json' && value.template.output.schema !== null ? JSON.stringify(value.template.output.schema, null, 2) : '')
          await refreshTemplates()
          setStatus({ kind: 'ok', text: tr(creating ? 'templateCreated' : 'templateSaved') })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('templateSaveFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [refreshTemplates, selectedTemplateId, templateDraft, tr])

      const deleteTemplateDraft = useCallback(async () => {
        const id = selectedTemplateId !== null ? selectedTemplateId : (templateDraft === null ? '' : templateDraft.id)
        if (typeof id !== 'string' || id === '') return
        if (!confirmDeleteTemplate) {
          setConfirmDeleteTemplate(true)
          return
        }
        setBusy('template')
        try {
          await apiCall('templateDelete', { id })
          await refreshTemplates()
          setTemplateDraft(null)
          setSelectedTemplateId(null)
          setConfirmDeleteTemplate(false)
          setStatus({ kind: 'ok', text: tr('templateDeleted') })
        } catch (error) {
          setStatus({ kind: 'error', text: `${tr('templateDeleteFailed')}${friendlyError(tr, error)}` })
        } finally {
          setBusy('')
        }
      }, [confirmDeleteTemplate, refreshTemplates, selectedTemplateId, templateDraft, tr])

      const addTemplateToFlow = useCallback((template) => {
        const current = draftRef.current
        if (current === null) {
          say('error', tr('addToFlowUnavailable'))
          return
        }
        if (template === null || typeof template !== 'object' || typeof template.name !== 'string') return
        const base = typeof template.id === 'string' && template.id !== '' ? template.id : 'agent'
        let id = base
        let counter = 1
        while (current.agents.some(agent => agent.id === id)) {
          counter += 1
          id = `${base.slice(0, 28)}-${counter}`
        }
        const index = current.agents.length
        const agent = {
          id,
          name: template.name,
          readme: typeof template.readme === 'string' ? template.readme : '',
          permissions: clone(template.permissions !== null && typeof template.permissions === 'object' ? template.permissions : { mode: 'all', tools: [] }),
          output: clone(template.output !== null && typeof template.output === 'object' ? template.output : { format: 'markdown', schema: null }),
          ...(typeof template.id === 'string' && template.id !== '' ? { template: template.id } : {}),
          position: { x: 120 + (index % 3) * 300, y: 120 + Math.floor(index / 3) * 190 },
        }
        revisionRef.current += 1
        setDraft((previous) => {
          if (previous === null) return previous
          const next = clone(previous)
          next.agents.push(agent)
          return next
        })
        setDirty(true)
        setSelectedNodeId(id)
        setSelectedEdgeId(null)
        setConfirmDeleteNode(null)
        setView('flow')
        say('ok', tr('addedTemplate'))
      }, [tr])

      // A tooltip belongs to the element it was opened on; hide it whenever the
      // inspector context changes.
      useEffect(() => {
        setToolTip(null)
      }, [view, selectedNodeId, selectedTemplateId])

      // Escape cancels Connect. Destructive edits deliberately have no global
      // keyboard shortcut: a focused card must not be deleted by a stray key.
      useEffect(() => {
        const onKeyDown = (event) => {
          if (event.key !== 'Escape') return
          setConnectMode(false)
          setConnectFrom(null)
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [])

      // Warn before a reload drops unsaved canvas edits.
      useEffect(() => {
        if (!dirty) return undefined
        const onBeforeUnload = (event) => {
          event.preventDefault()
          event.returnValue = ''
          return ''
        }
        window.addEventListener('beforeunload', onBeforeUnload)
        return () => window.removeEventListener('beforeunload', onBeforeUnload)
      }, [dirty])

      /* ---------------------------------------------------------- render -- */

      if (loading) {
        return h('div', { className: 'afs-root' }, h('div', { className: 'afs-empty' }, h('div', { className: 'afs-empty-card' }, h('div', { className: 'afs-hint' }, tr('loading')))))
      }

      if (loadError !== '') {
        return h('div', { className: 'afs-root' },
          h('div', { className: 'afs-empty' },
            h('div', { className: 'afs-empty-card' },
              h('div', { className: 'afs-empty-title' }, tr('loadErrorTitle')),
              h('div', { className: 'afs-error-text' }, loadError),
              h('div', { style: { marginTop: '16px' } },
                h('button', { type: 'button', className: 'afs-btn primary', onClick: () => { void bootstrap() } }, tr('retry'))))))
      }

      const tools = meta !== null && Array.isArray(meta.tools) ? meta.tools : []
      const flow = draft
      const showEmpty = flow === null
      const schemaBlocked = schemaIssue !== null
      const statusKind = schemaBlocked ? 'error' : status.kind
      const statusText = schemaBlocked ? schemaIssue.message : dirty ? tr('unsaved') : status.text

      const reviewStatus = flow === null || flow.review === null || typeof flow.review !== 'object'
        ? 'approved'
        : flow.review.status === 'approved' ? 'approved' : 'draft'
      const reviewChip = h('span', { className: `afs-review ${reviewStatus}` },
        reviewStatus === 'approved' ? tr('reviewApproved') : tr('reviewDraft'))
      const flowToolbar = h(React.Fragment, null,
        flows.length > 0
          ? h('select', {
            className: 'afs-select',
            'aria-label': tr('flowSelect'),
            value: flow === null ? '' : flow.id,
            onChange: (event) => { switchFlow(event.target.value) },
          }, flows.map(row => h('option', { key: row.id, value: row.id }, `${row.name} · ${row.id}`)))
          : null,
        h('button', { type: 'button', className: 'afs-btn', onClick: createFlow, disabled: busy !== '' }, tr('newFlow')),
        h('button', { type: 'button', className: 'afs-btn primary', onClick: saveCurrent, disabled: flow === null || busy !== '' || !dirty || schemaBlocked }, tr('save')),
        h('button', {
          type: 'button',
          className: 'afs-btn',
          title: reviewStatus === 'approved' ? undefined : tr('needApproval'),
          onClick: runFlow,
          disabled: flow === null || busy !== '' || schemaBlocked || reviewStatus !== 'approved',
        }, tr('run')),
        h('button', { type: 'button', className: 'afs-btn ghost', onClick: refreshActive, disabled: flow === null || busy !== '' }, tr('refresh')),
        reviewStatus === 'draft' && flow !== null
          ? h('button', { type: 'button', className: 'afs-btn primary', onClick: approveFlow, disabled: busy !== '' }, tr('approve'))
          : null)
      const templateToolbar = h(React.Fragment, null,
        h('button', { type: 'button', className: 'afs-btn primary', onClick: newTemplate, disabled: busy !== '' }, tr('newTemplate')),
        templateDraft !== null && (selectedTemplateId !== null || templateDraft.id !== '')
          ? h('button', { type: 'button', className: 'afs-btn', onClick: saveTemplateDraft, disabled: busy !== '' }, tr('save'))
          : null,
        templateDraft !== null && (selectedTemplateId !== null || templateDraft.id !== '')
          ? h('button', { type: 'button', className: 'afs-btn ghost', onClick: refreshTemplates, disabled: busy !== '' }, tr('refresh'))
          : null)
      const header = h('header', { className: 'afs-toolbar' },
        h('div', { className: 'afs-brand' },
          h('span', { className: 'afs-brand-mark' }, h(FlowMark, { size: 20 })),
          h('span', null, tr('title'))),
        h('div', { className: 'afs-tabs', role: 'tablist' },
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': view === 'flow',
            className: `afs-tab ${view === 'flow' ? 'active' : ''}`,
            onClick: () => setView('flow'),
          }, tr('flowTab')),
          h('button', {
            type: 'button', role: 'tab', 'aria-selected': view === 'templates',
            className: `afs-tab ${view === 'templates' ? 'active' : ''}`,
            onClick: () => {
              setView('templates')
              if (templateDraft === null) newTemplate()
            },
          }, `${tr('templatesTab')} ${templates.length}`)),
        view === 'flow' ? flowToolbar : templateToolbar,
        h('span', { className: 'afs-spacer' }),
        view === 'flow' && flow !== null ? reviewChip : null,
        h('span', { className: `afs-status ${statusKind === 'error' ? 'error' : statusKind === 'ok' ? 'ok' : ''}`, role: 'status', 'aria-live': 'polite' },
          statusText))

      const restoreBanner = restorable === null ? null : h('div', { className: 'afs-restore' },
        h('div', { className: 'afs-restore-text' },
          h('strong', null, tr('restoreTitle')),
          h('div', { className: 'afs-hint' }, tr('restoreHint'))),
        h('button', { type: 'button', className: 'afs-btn small primary', onClick: restoreDraft }, tr('restore')),
        h('button', { type: 'button', className: 'afs-btn small ghost', onClick: discardDraft }, tr('discardDraft')))

      const knownToolNames = new Set(tools.map(tool => tool.name))
      const toolsUnavailable = tools.length === 0

      const hideToolTip = () => { if (toolTip !== null) setToolTip(null) }

      const showToolTip = (event, tool) => {
        const rect = event.currentTarget.getBoundingClientRect()
        const width = 320
        const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : 1280
        const viewportHeight = typeof window !== 'undefined' ? window.innerHeight : 800
        let left = rect.right + 10
        if (left + width > viewportWidth - 8) left = Math.max(8, rect.left - width - 10)
        const top = Math.max(8, Math.min(rect.top - 6, viewportHeight - 150))
        setToolTip({ name: tool.name, description: tool.description, left, top })
      }

      const toolRow = (tool, checked, onToggle) => h('label', {
        key: tool.name,
        className: 'afs-tool-row',
        onPointerEnter: (event) => showToolTip(event, tool),
        onPointerLeave: hideToolTip,
        onFocus: (event) => showToolTip(event, tool),
        onBlur: hideToolTip,
      },
      h('input', { type: 'checkbox', checked, onChange: onToggle }),
      h('span', { className: 'afs-tool-name' }, tool.name))

      /**
       * One permissions editor for agent nodes and templates: capability groups
       * (read-only / write / execute / ...) with presets, plus the raw allow/deny
       * tool list for advanced cases.
       */
      const renderPermissionsEditor = (permissions, onChange) => {
        const mode = permissions !== null && typeof permissions === 'object' ? permissions.mode : 'all'
        const caps = Array.isArray(permissions?.capabilities) ? permissions.capabilities : []
        const list = Array.isArray(permissions?.tools) ? permissions.tools : []
        const unknown = list.filter(name => !knownToolNames.has(name))
        return h('div', null,
          h('select', {
            className: 'afs-select', value: mode, 'aria-label': tr('permissions'),
            onChange: (event) => onChange({ ...permissions, mode: event.target.value }),
          },
          h('option', { value: 'capability' }, tr('permissionsCapability')),
          h('option', { value: 'all' }, tr('permissionsAll')),
          h('option', { value: 'allow' }, tr('permissionsAllow')),
          h('option', { value: 'deny' }, tr('permissionsDeny'))),
          mode === 'all'
            ? h('div', { className: 'afs-hint', style: { marginTop: '6px' } }, tr('permissionsHint'))
            : mode === 'capability'
              ? h('div', null,
                h('div', { className: 'afs-preset-row' }, CAPABILITY_PRESETS.map(preset => h('button', {
                  key: preset.label,
                  type: 'button',
                  className: `afs-btn small ${caps.length === preset.caps.length && preset.caps.every(capability => caps.includes(capability)) ? 'primary' : ''}`,
                  onClick: () => onChange({ ...permissions, capabilities: [...preset.caps] }),
                }, tr(preset.label)))),
                h('div', { className: 'afs-cap-list' }, CAPABILITY_KEYS.map(key => h('label', { key, className: 'afs-cap-row' },
                  h('input', {
                    type: 'checkbox',
                    checked: caps.includes(key),
                    onChange: (event) => {
                      const set = new Set(caps)
                      if (event.target.checked) set.add(key)
                      else set.delete(key)
                      onChange({ ...permissions, capabilities: [...set] })
                    },
                  }),
                  h('span', { className: 'afs-cap-text' },
                    h('span', { className: 'afs-cap-label' }, tr(capabilityLabelKey(key))),
                    h('span', { className: 'afs-hint' }, tr(capabilityHintKey(key))))))),
                h('div', { className: 'afs-hint', style: { marginTop: '6px' } }, tr('capabilitiesHint')))
              : h('div', null,
                h('input', {
                  className: 'afs-input', placeholder: tr('filterTools'), value: toolFilter,
                  'aria-label': tr('filterTools'),
                  onChange: (event) => setToolFilter(event.target.value),
                  style: { marginBottom: '6px', marginTop: '6px' },
                }),
                h('div', { className: 'afs-tool-list', onScroll: hideToolTip },
                  tools.length === 0
                    ? h('div', { className: 'afs-hint' }, tr(toolsUnavailable ? 'toolsUnavailable' : 'noTools'))
                    : tools.filter(tool => tool.name.toLowerCase().includes(toolFilter.toLowerCase())).map(tool => toolRow(tool, list.includes(tool.name), (event) => {
                      const set = new Set(list)
                      if (event.target.checked) set.add(tool.name)
                      else set.delete(tool.name)
                      onChange({ ...permissions, tools: [...set] })
                    }))),
                unknown.length > 0
                  ? h('div', { style: { marginTop: '8px' } },
                    h('div', { className: 'afs-hint' }, tr('unknownTools')),
                    h('div', { className: 'afs-node-meta', style: { marginTop: '4px' } },
                      unknown.map(name => h('span', { key: name, className: 'afs-badge afs-unknown-tool' },
                        h('span', { className: 'afs-tool-name' }, name),
                        h('button', {
                          type: 'button',
                          className: 'afs-chip-remove',
                          'aria-label': `${tr('remove')} ${name}`,
                          onClick: () => onChange({ ...permissions, tools: list.filter(tool => tool !== name) }),
                        }, '×')))))
                  : null,
                h('div', { className: 'afs-hint' }, `${list.length} ${tr('selectedCount')}`),
                h('div', { className: 'afs-hint' }, tr('permissionsHint'))))
      }

      const toolTipNode = toolTip === null ? null : h('div', {
        className: 'afs-tooltip', role: 'tooltip',
        style: { left: `${toolTip.left}px`, top: `${toolTip.top}px` },
      },
      h('div', { className: 'afs-tooltip-name' }, toolTip.name),
      h('div', { className: 'afs-tooltip-desc' }, toolTip.description === '' ? ' ' : toolTip.description))

      const templateCard = (template) => h('div', {
        key: template.id,
        className: `afs-template-card ${selectedTemplateId === template.id ? 'selected' : ''}`,
        role: 'button',
        tabIndex: 0,
        onClick: () => selectTemplate(template.id),
        onKeyDown: (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return
          event.preventDefault()
          selectTemplate(template.id)
        },
      },
      h('div', { className: 'afs-template-head' },
        h('span', { className: 'afs-node-dot' }),
        h('span', { className: 'afs-template-name' }, template.name),
        h('span', { className: 'afs-node-id' }, template.id)),
      h('div', { className: 'afs-template-desc' }, template.description === '' ? ' ' : template.description),
      h('div', { className: 'afs-node-meta' },
        h('span', { className: 'afs-badge' }, template.permissions.mode === 'all'
          ? tr('allTools')
          : template.permissions.mode === 'capability'
            ? `${(template.permissions.capabilities ?? []).length} ${tr('capabilitiesCount')}`
            : `${(template.permissions.tools ?? []).length} ${tr('templateTools')}`),
        h('span', { className: `afs-badge ${template.output.format === 'json' ? 'format-json' : ''}` }, template.output.format)),
      h('div', { className: 'afs-template-actions' },
        h('button', {
          type: 'button', className: 'afs-btn small primary',
          onClick: (event) => { event.stopPropagation(); addTemplateToFlow(template) },
          disabled: draft === null || busy !== '',
          title: draft === null ? tr('addToFlowUnavailable') : undefined,
        }, tr('addToFlow'))))

      const templateInspector = templateDraft === null
        ? h('div', null,
          h('div', { className: 'afs-inspector-head' }, h('span', { className: 'afs-inspector-title' }, tr('templates'))),
          h('div', { className: 'afs-hint' }, tr('templatesHint')))
        : h('div', null,
          h('div', { className: 'afs-inspector-head' },
            h('span', { className: 'afs-inspector-title' },
              `${tr('templates')} · ${templateDraft.name === '' ? tr('newTemplate') : templateDraft.name}`),
            h('button', {
              type: 'button', className: 'afs-btn ghost small',
              onClick: () => { setTemplateDraft(null); setSelectedTemplateId(null); setConfirmDeleteTemplate(false) },
            }, tr('close'))),
          h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('templateName')),
            h('input', {
              className: 'afs-input', value: templateDraft.name, 'aria-label': tr('templateName'),
              onChange: (event) => patchTemplateDraft((template) => { template.name = event.target.value }),
            }),
            (selectedTemplateId !== null ? selectedTemplateId : templateDraft.id) !== ''
              ? h('div', { className: 'afs-mono', style: { marginTop: '4px' } }, selectedTemplateId !== null ? selectedTemplateId : templateDraft.id)
              : null),
          h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('templateDescription')),
            h('textarea', {
              className: 'afs-textarea', rows: 2, value: templateDraft.description,
              'aria-label': tr('templateDescription'), style: { fontFamily: 'inherit', fontSize: '13px' },
              onChange: (event) => patchTemplateDraft((template) => { template.description = event.target.value }),
            })),
          h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('readme')),
            h('textarea', {
              className: 'afs-textarea', rows: 10, value: templateDraft.readme, 'aria-label': tr('readme'),
              onChange: (event) => patchTemplateDraft((template) => { template.readme = event.target.value }),
            }),
            h('div', { className: 'afs-hint' }, tr('readmeHint'))),
          h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('permissions')),
            renderPermissionsEditor(templateDraft.permissions, (next) => patchTemplateDraft((template) => {
              template.permissions = next
            }))),
          h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('output')),
            h('select', {
              className: 'afs-select', value: templateDraft.output.format, 'aria-label': tr('output'),
              onChange: (event) => {
                const format = event.target.value
                patchTemplateDraft((template) => {
                  template.output.format = format
                  if (format === 'json' && (template.output.schema === null || template.output.schema === undefined)) {
                    template.output.schema = { type: 'object', properties: {}, additionalProperties: true }
                  }
                  if (format !== 'json') template.output.schema = null
                })
                if (format === 'json') {
                  setTemplateSchemaText(JSON.stringify(templateDraft.output.schema ?? { type: 'object', properties: {}, additionalProperties: true }, null, 2))
                }
              },
            },
            h('option', { value: 'markdown' }, tr('outputMarkdown')),
            h('option', { value: 'text' }, tr('outputText')),
            h('option', { value: 'json' }, tr('outputJson'))),
            templateDraft.output.format === 'json'
              ? h('div', null,
                h('label', { className: 'afs-label', style: { marginTop: '8px' } }, tr('schema')),
                h('textarea', {
                  className: 'afs-textarea', rows: 8, value: templateSchemaText, 'aria-label': tr('schema'),
                  onChange: (event) => {
                    setTemplateSchemaText(event.target.value)
                    try {
                      const parsed = JSON.parse(event.target.value)
                      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type === 'object') {
                        patchTemplateDraft((template) => { template.output.schema = parsed })
                      }
                    } catch {
                      // Invalid draft schema stays local until it parses.
                    }
                  },
                }))
              : null),
          h('div', { className: 'afs-divider' }),
          h('button', {
            type: 'button', className: 'afs-btn danger', disabled: busy !== '',
            onClick: deleteTemplateDraft,
          }, confirmDeleteTemplate ? tr('confirmDeleteTemplate') : tr('deleteTemplate')))

      if (view === 'templates') {
        return h('div', { className: 'afs-root' },
          header,
          h('div', { className: 'afs-body' },
            h('div', { className: 'afs-templates-wrap' },
              h('div', { className: 'afs-hint afs-templates-hint' }, tr('templatesHint')),
              templates.length === 0
                ? h('div', { className: 'afs-empty' },
                  h('div', { className: 'afs-empty-card' },
                    h('div', { className: 'afs-empty-title' }, tr('noTemplates')),
                    h('div', { style: { marginTop: '16px' } },
                      h('button', { type: 'button', className: 'afs-btn primary', onClick: newTemplate, disabled: busy !== '' }, tr('newTemplate')))))
                : h('div', { className: 'afs-templates' }, templates.map(templateCard))),
            h('aside', { className: 'afs-inspector', 'aria-label': tr('inspector') }, templateInspector)),
          toolTipNode)
      }

      if (showEmpty) {
        return h('div', { className: 'afs-root' }, header, restoreBanner,
          h('div', { className: 'afs-empty' },
            h('div', { className: 'afs-empty-card' },
              h('div', { className: 'afs-empty-title' }, tr('emptyTitle')),
              h('div', { className: 'afs-hint' }, tr('emptyHint')),
              h('div', { style: { marginTop: '16px' } },
                h('button', { type: 'button', className: 'afs-btn primary', onClick: createFlow, disabled: busy !== '' }, tr('newFlow'))))))
      }

      const size = canvasSize(flow)
      const agentById = new Map(flow.agents.map(agent => [agent.id, agent]))

      const connectBanner = connectMode || connectFrom !== null
        ? h('div', { className: 'afs-banner' },
          h('span', null, connectFrom === null ? tr('connectPickSource') : tr('connectPickTarget')),
          h('button', { type: 'button', className: 'afs-btn small', onClick: () => { setConnectMode(false); setConnectFrom(null) } }, tr('connectCancel')))
        : null

      const canvas = h('div', {
        className: 'afs-canvas-wrap',
        onClick: () => {
          if (connectRef.current.connectMode || connectRef.current.connectFrom !== null) return
          if (selectionRef.current.selectedNodeId !== null || selectionRef.current.selectedEdgeId !== null) {
            setSelectedNodeId(null)
            setSelectedEdgeId(null)
            setConfirmDeleteNode(null)
          }
        },
      },
      connectBanner,
      h('div', { className: 'afs-canvas', style: { width: `${size.width}px`, height: `${size.height}px` } },
        h('svg', { className: 'afs-edges', width: size.width, height: size.height, 'aria-hidden': true },
          h('defs', null,
            h('marker', { id: 'afs-arrow', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
              h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'context-stroke' })),
            h('marker', { id: 'afs-arrow-selected', viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' },
              h('path', { d: 'M 0 0 L 10 5 L 0 10 z', fill: 'var(--dsw-alias-brand-primary)' }))),
          flow.edges.map((edge) => {
            const source = agentById.get(edge.from)
            const target = agentById.get(edge.to)
            if (source === undefined || target === undefined) return null
            const selected = edge.id === selectedEdgeId
            const d = edgePath(source, target)
            const midX = (source.position.x + NODE_W / 2 + target.position.x + NODE_W / 2) / 2
            const midY = (source.position.y + NODE_H + target.position.y) / 2
            const feedLabel = edge.feed === 'full' ? tr('feedFull') : edge.feed === 'summary' ? tr('feedSummary') : edge.feed === 'structured' ? tr('feedStructured') : tr('feedNone')
            const edgeLabel = edge.wait === false ? `${feedLabel} · ${tr('edgeNoWait')}` : feedLabel
            return h('g', { key: edge.id },
              h('path', {
                d,
                fill: 'none',
                stroke: selected ? 'var(--dsw-alias-brand-primary)' : 'var(--dsw-alias-border-l2)',
                strokeWidth: selected ? 2.6 : 1.8,
                strokeDasharray: edge.wait === false ? '5 4' : undefined,
                markerEnd: selected ? 'url(#afs-arrow-selected)' : 'url(#afs-arrow)',
              }),
              h('path', {
                d,
                className: 'afs-edge-hit',
                onClick: (event) => {
                  event.stopPropagation()
                  if (connectRef.current.connectMode || connectRef.current.connectFrom !== null) return
                  setSelectedEdgeId(edge.id)
                  setSelectedNodeId(null)
                },
              }),
              h('text', {
                x: midX, y: midY, textAnchor: 'middle', className: `afs-edge-label ${selected ? 'selected' : ''}`,
              }, edgeLabel))
          })),
        flow.agents.map((agent) => {
          const inputs = incomingEdges(flow, agent.id).length
          const outputs = outgoingEdges(flow, agent.id).length
          const selected = agent.id === selectedNodeId
          const isSource = connectFrom === agent.id
          const toolsLabel = agent.permissions.mode === 'all'
            ? tr('allTools')
            : agent.permissions.mode === 'capability'
              ? `${(agent.permissions.capabilities ?? []).length} ${tr('capabilitiesCount')}`
              : `${agent.permissions.mode === 'allow' ? tr('permissionsAllow') : tr('permissionsDeny')} · ${(agent.permissions.tools ?? []).length}`
          const summary = readmeSummary(agent)
          return h('div', {
            key: agent.id,
            className: `afs-node ${selected ? 'selected' : ''} ${isSource ? 'connecting-source' : ''} ${connectMode || connectFrom !== null ? 'connecting-target' : ''}`,
            style: { left: `${agent.position.x}px`, top: `${agent.position.y}px` },
            role: 'button',
            tabIndex: 0,
            'aria-label': `${agent.name} ${agent.id}`,
            onPointerDown: (event) => startNodeDrag(event, agent),
            onClick: (event) => { event.stopPropagation() },
            onKeyDown: (event) => {
              if (event.key !== 'Enter' && event.key !== ' ') return
              event.preventDefault()
              if (pickConnect(agent)) return
              setSelectedNodeId(agent.id)
              setSelectedEdgeId(null)
              setConfirmDeleteNode(null)
            },
          },
          h('div', { className: 'afs-node-head' },
            h('span', { className: 'afs-node-dot' }),
            h('span', { className: 'afs-node-name' }, agent.name),
            h('span', { className: 'afs-node-id' }, agent.id)),
          h('div', { className: 'afs-node-readme' }, summary === '' ? tr('readmeEmpty') : summary),
          h('div', { className: 'afs-node-meta' },
            h('span', { className: `afs-badge ${agent.output.format === 'json' ? 'format-json' : ''}` }, agent.output.format),
            h('span', { className: 'afs-badge' }, flow.execution === 'subagent' ? tr('badgeSubagent') : tr('badgeSession')),
            h('span', { className: 'afs-badge' }, toolsLabel),
            inputs > 0 ? h('span', { className: 'afs-badge' }, `${inputs} ${tr('inputsCount')}`) : null,
            outputs > 0 ? h('span', { className: 'afs-badge' }, `${outputs} ${tr('outputsCount')}`) : null))
        })),
      null)

      const canvasTools = h('div', { className: 'afs-canvas-tools' },
        h('button', { type: 'button', className: 'afs-btn small', onClick: addAgent }, `＋ ${tr('addAgent')}`),
        h('button', {
          type: 'button',
          className: `afs-btn small ${connectMode ? 'primary' : ''}`,
          onClick: () => {
            setConnectMode(!connectMode)
            setConnectFrom(null)
          },
        }, connectMode ? tr('connectCancel') : tr('connectIdle')),
        h('span', { className: 'afs-hint' }, connectMode ? tr('connectHint') : tr('canvasHint')))

      const flowSettings = flow === null ? null : h('div', null,
        h('div', { className: 'afs-inspector-head' }, h('span', { className: 'afs-inspector-title' }, tr('flowSettings'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('name')),
          h('input', {
            className: 'afs-input', value: flow.name, 'aria-label': tr('name'),
            onChange: (event) => commit(next => { next.name = event.target.value }),
          })),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('description')),
          h('textarea', {
            className: 'afs-textarea', rows: 3, value: flow.description, 'aria-label': tr('description'),
            onChange: (event) => commit(next => { next.description = event.target.value }),
          })),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('concurrency')),
          h('select', {
            className: 'afs-select', value: String(flow.concurrency), 'aria-label': tr('concurrency'),
            onChange: (event) => commit(next => { next.concurrency = Number(event.target.value) }),
          }, [1, 2, 3, 4, 5, 6, 7, 8].map(value => h('option', { key: value, value: String(value) }, String(value)))),
          h('div', { className: 'afs-hint' }, tr('concurrencyHint'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('execution')),
          h('select', {
            className: 'afs-select',
            value: flow.execution === 'subagent' ? 'subagent' : 'session',
            'aria-label': tr('execution'),
            onChange: (event) => commit((next) => { next.execution = event.target.value }),
          },
          h('option', { value: 'session' }, tr('executionSession')),
          h('option', { value: 'subagent' }, tr('executionSubagent'))),
          h('div', { className: 'afs-hint' }, tr('executionHint'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('extraFolders')),
          (Array.isArray(flow.extraFolders) ? flow.extraFolders : []).length === 0
            ? h('div', { className: 'afs-hint' }, tr('extraFoldersEmpty'))
            : (Array.isArray(flow.extraFolders) ? flow.extraFolders : []).map((folder, index) => h('div', { key: index, className: 'afs-row', style: { marginBottom: '6px' } },
              h('input', {
                className: 'afs-input afs-grow',
                value: folder.path,
                placeholder: '/absolute/folder/path',
                'aria-label': tr('folderPath'),
                onChange: (event) => commit((next) => {
                  if (!Array.isArray(next.extraFolders)) next.extraFolders = []
                  next.extraFolders[index] = { ...next.extraFolders[index], path: event.target.value }
                }),
              }),
              h('select', {
                className: 'afs-select',
                value: folder.mode === 'write' ? 'write' : 'read',
                'aria-label': tr('folderAccess'),
                onChange: (event) => commit((next) => {
                  next.extraFolders[index] = { ...next.extraFolders[index], mode: event.target.value }
                }),
              },
              h('option', { value: 'read' }, tr('folderRead')),
              h('option', { value: 'write' }, tr('folderWrite'))),
              h('button', {
                type: 'button', className: 'afs-btn small ghost',
                'aria-label': tr('removeFolder'),
                onClick: () => commit((next) => { next.extraFolders = next.extraFolders.filter((_, itemIndex) => itemIndex !== index) }),
              }, '×'))),
          h('button', {
            type: 'button', className: 'afs-btn small',
            onClick: () => commit((next) => {
              if (!Array.isArray(next.extraFolders)) next.extraFolders = []
              next.extraFolders = [...next.extraFolders, { path: '', mode: 'read' }]
            }),
          }, `＋ ${tr('addFolder')}`),
          h('div', { className: 'afs-hint' }, tr('extraFoldersHint'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('brief')),
          h('textarea', {
            className: 'afs-textarea', rows: 4,
            value: typeof flow.brief === 'string' ? flow.brief : '',
            'aria-label': tr('brief'),
            style: { fontFamily: 'inherit', fontSize: '13px' },
            onChange: (event) => commit((next) => { next.brief = event.target.value }),
          }),
          h('div', { className: 'afs-hint' }, tr('briefHint'))),
        h('div', { className: 'afs-field' },
          h('div', { className: 'afs-row' },
            h('span', { className: `afs-review ${reviewStatus}` },
              reviewStatus === 'approved' ? tr('reviewApproved') : tr('reviewDraft')),
            reviewStatus === 'draft'
              ? h('button', { type: 'button', className: 'afs-btn small primary', onClick: approveFlow, disabled: busy !== '' }, tr('approve'))
              : null),
          h('div', { className: 'afs-hint' },
            reviewStatus === 'draft' ? tr('approveHint') : tr('flowApproved'))),
        h('div', { className: 'afs-stat-row' },
          h('span', null, h('strong', null, String(flow.agents.length)), ` ${tr('agentCount')}`),
          h('span', null, h('strong', null, String(flow.edges.length)), ` ${tr('edgeCount')}`),
          h('span', null, `${templates.length} ${tr('templatesCount')}`)),
        directory !== ''
          ? h('div', { className: 'afs-field' },
            h('label', { className: 'afs-label' }, tr('store')),
            h('div', { className: 'afs-code', title: directory }, directory),
            h('div', { className: 'afs-hint' }, tr('storeHint')))
          : null,
        h('div', { className: 'afs-divider' }),
        h('div', { className: 'afs-field' },
          h('div', { className: 'afs-label' }, tr('runs')),
          runs.length === 0
            ? h('div', { className: 'afs-hint' }, tr('noRuns'))
            : h('div', null, runs.map(run => h('div', { key: run.runId, className: 'afs-run-row' },
              h('span', { className: `afs-run-dot ${run.status}` }),
              h('span', { className: 'afs-run-meta' }, `${runStatusLabel(tr, run.status)} · ${run.nodeCount} ${tr('agentCount')} · ${run.okCount}/${run.nodeCount}`),
              h('span', { className: 'afs-run-time' }, formatRunTime(run.startedAt)))))),
        h('div', { className: 'afs-divider' }),
        h('button', {
          type: 'button', className: 'afs-btn danger', onClick: deleteFlow, disabled: busy !== '',
        }, confirmDeleteFlow ? tr('confirmDeleteFlow') : tr('deleteFlow')),
        confirmDeleteFlow ? h('div', { className: 'afs-hint', style: { marginTop: '6px' } }, tr('deleteNoUndo')) : null)

      const nodeSettings = selectedAgent === null ? null : h('div', null,
        h('div', { className: 'afs-inspector-head' },
          h('span', { className: 'afs-inspector-title' }, `${tr('nodeSettings')} · ${selectedAgent.name}`),
          h('button', {
            type: 'button', className: 'afs-btn ghost small',
            onClick: () => setSelectedNodeId(null),
          }, tr('close'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('name')),
          h('input', {
            className: 'afs-input', value: selectedAgent.name, 'aria-label': tr('name'),
            onChange: (event) => patchAgent(selectedAgent.id, (agent) => { agent.name = event.target.value }),
          }),
          typeof selectedAgent.template === 'string'
            ? h('div', { className: 'afs-node-meta', style: { marginTop: '6px' } },
              h('span', { className: 'afs-badge' }, `${tr('templatesTab')}: ${selectedAgent.template}`))
            : null,
          readmePaths[selectedAgent.id] !== undefined
            ? h('div', { className: 'afs-hint afs-mono', title: readmePaths[selectedAgent.id] }, readmePaths[selectedAgent.id])
            : null),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('readme')),
          h('textarea', {
            className: 'afs-textarea', rows: 10, value: selectedAgent.readme, 'aria-label': tr('readme'),
            placeholder: tr('readmeHint'),
            onChange: (event) => patchAgent(selectedAgent.id, (agent) => { agent.readme = event.target.value }),
          }),
          h('div', { className: 'afs-hint' }, tr('readmeHint'))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('permissions')),
          renderPermissionsEditor(selectedAgent.permissions, (next) => patchAgent(selectedAgent.id, (agent) => {
            agent.permissions = next
          }))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('output')),
          h('select', {
            className: 'afs-select', value: selectedAgent.output.format, 'aria-label': tr('output'),
            onChange: (event) => {
              const format = event.target.value
              patchAgent(selectedAgent.id, (agent) => {
                agent.output.format = format
                if (format === 'json' && (agent.output.schema === null || agent.output.schema === undefined)) {
                  agent.output.schema = { type: 'object', properties: {}, additionalProperties: true }
                }
                if (format !== 'json') agent.output.schema = null
              })
              if (format === 'json') {
                const schema = selectedAgent.output.schema !== null && selectedAgent.output.schema !== undefined
                  ? selectedAgent.output.schema
                  : { type: 'object', properties: {}, additionalProperties: true }
                setSchemaText(JSON.stringify(schema, null, 2))
              }
              setSchemaIssue(null)
            },
          },
          h('option', { value: 'markdown' }, tr('outputMarkdown')),
          h('option', { value: 'text' }, tr('outputText')),
          h('option', { value: 'json' }, tr('outputJson'))),
          selectedAgent.output.format === 'json'
            ? h('div', null,
              h('label', { className: 'afs-label', style: { marginTop: '8px' } }, tr('schema')),
              h('textarea', {
                className: 'afs-textarea', rows: 10, value: schemaText,
                'aria-label': tr('schema'),
                'aria-invalid': schemaIssue !== null && schemaIssue.agentId === selectedAgent.id ? 'true' : 'false',
                'aria-describedby': 'afs-schema-error',
                onChange: (event) => applySchema(event.target.value),
              }),
              schemaIssue !== null && schemaIssue.agentId === selectedAgent.id
                ? h('div', { className: 'afs-error-text', id: 'afs-schema-error', role: 'alert' },
                  h('div', null, schemaIssue.message),
                  h('button', {
                    type: 'button', className: 'afs-btn small', style: { marginTop: '6px' },
                    onClick: () => {
                      const schema = selectedAgent.output.schema !== null && selectedAgent.output.schema !== undefined
                        ? selectedAgent.output.schema
                        : { type: 'object', properties: {}, additionalProperties: true }
                      setSchemaText(JSON.stringify(schema, null, 2))
                      setSchemaIssue(null)
                    },
                  }, tr('discard')))
                : null,
              h('div', { className: 'afs-hint' }, tr('outputJsonHint')))
            : null),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('inputs')),
          incomingEdges(flow, selectedAgent.id).length === 0
            ? h('div', { className: 'afs-hint' }, tr('noInputs'))
            : incomingEdges(flow, selectedAgent.id).map((edge) => {
              const source = agentById.get(edge.from)
              return h('div', { key: edge.id, className: 'afs-conn' },
                h('div', { className: 'afs-conn-head' },
                  h('span', { className: 'afs-conn-from' }, source === undefined ? edge.from : source.name),
                  h('span', { className: 'afs-arrow' }, '→'),
                  h('span', null, edge.to)),
                h('div', { className: 'afs-row' },
                  h('select', {
                    className: 'afs-select afs-grow', value: edge.feed,
                    'aria-label': `${tr('feed')} ${source === undefined ? edge.from : source.name}`,
                    onChange: (event) => patchEdge(edge.id, (target) => { target.feed = event.target.value }),
                  },
                  h('option', { value: 'full' }, tr('feedFull')),
                  h('option', { value: 'summary' }, tr('feedSummary')),
                  h('option', { value: 'structured' }, tr('feedStructured')),
                  h('option', { value: 'none' }, tr('feedNone'))),
                  h('button', { type: 'button', className: 'afs-btn small ghost', onClick: () => removeEdge(edge.id), 'aria-label': tr('deleteEdge') }, '×')),
                h('label', {
                  style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer' },
                },
                h('input', {
                  type: 'checkbox',
                  checked: edge.wait !== false,
                  onChange: (event) => patchEdge(edge.id, (target) => { target.wait = event.target.checked }),
                }),
                h('span', null, tr('waitForUpstream'))),
                h('div', { className: 'afs-hint' }, tr('waitHint')))
            })),
        h('div', { className: 'afs-divider' }),
        h('button', {
          type: 'button',
          className: 'afs-btn danger',
          onClick: () => {
            if (confirmDeleteNode !== selectedAgent.id) {
              setConfirmDeleteNode(selectedAgent.id)
              return
            }
            setConfirmDeleteNode(null)
            removeNode(selectedAgent.id)
          },
        }, confirmDeleteNode === selectedAgent.id ? tr('confirmDeleteNode') : tr('deleteNode')),
        confirmDeleteNode === selectedAgent.id
          ? h('div', { className: 'afs-hint', style: { marginTop: '6px' } }, tr('deleteNoUndo'))
          : null)

      const edgeSettings = selectedEdge === null ? null : h('div', null,
        h('div', { className: 'afs-inspector-head' },
          h('span', { className: 'afs-inspector-title' }, tr('edgeSettings')),
          h('button', { type: 'button', className: 'afs-btn ghost small', onClick: () => setSelectedEdgeId(null) }, tr('close'))),
        h('div', { className: 'afs-field' },
          h('div', { className: 'afs-row' },
            h('span', { className: 'afs-conn-from' }, agentById.get(selectedEdge.from)?.name ?? selectedEdge.from),
            h('span', { className: 'afs-arrow' }, '→'),
            h('span', { className: 'afs-conn-from' }, agentById.get(selectedEdge.to)?.name ?? selectedEdge.to))),
        h('div', { className: 'afs-field' },
          h('label', { className: 'afs-label' }, tr('feed')),
          h('select', {
            className: 'afs-select', value: selectedEdge.feed, 'aria-label': tr('feed'),
            onChange: (event) => patchEdge(selectedEdge.id, (edge) => { edge.feed = event.target.value }),
          },
          h('option', { value: 'full' }, tr('feedFull')),
          h('option', { value: 'summary' }, tr('feedSummary')),
          h('option', { value: 'structured' }, tr('feedStructured')),
          h('option', { value: 'none' }, tr('feedNone'))),
          h('div', { className: 'afs-hint' }, tr('feedHint'))),
        h('div', { className: 'afs-field' },
          h('label', {
            style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: 'var(--dsw-alias-label-secondary)', cursor: 'pointer' },
          },
          h('input', {
            type: 'checkbox',
            checked: selectedEdge.wait !== false,
            onChange: (event) => patchEdge(selectedEdge.id, (edge) => { edge.wait = event.target.checked }),
          }),
          h('span', null, tr('waitForUpstream'))),
          h('div', { className: 'afs-hint' }, tr('waitHint'))),
        h('div', { className: 'afs-divider' }),
        h('button', { type: 'button', className: 'afs-btn danger', onClick: () => removeEdge(selectedEdge.id) }, tr('deleteEdge')))

      const inspectorBody = selectedAgent !== null ? nodeSettings : selectedEdge !== null ? edgeSettings : flowSettings

      return h('div', { className: 'afs-root' },
        header,
        restoreBanner,
        h('div', { className: 'afs-body' },
          h('div', { style: { display: 'flex', flexDirection: 'column', flex: '1 1 auto', minWidth: 0 } },
            canvas,
            canvasTools),
          h('aside', { className: 'afs-inspector', 'aria-label': tr('inspector') },
            h('div', { className: 'afs-inspector-head' },
              h('span', { className: 'afs-inspector-title' },
                dirty ? tr('unsaved') : tr('subtitle')),
              selectedNodeId !== null || selectedEdgeId !== null
                ? h('button', {
                  type: 'button', className: 'afs-btn ghost small',
                  onClick: () => { setSelectedNodeId(null); setSelectedEdgeId(null) },
                }, tr('deselect'))
                : null),
            inspectorBody)),
        toolTipNode)
    }

    /* ---------------------------------------------------------------- apply -- */

    function runFlowInChat(ctx, tr, flow) {
      const uiWorkspace = ctx.get('uiWorkspace')
      if (uiWorkspace === null || uiWorkspace === undefined || typeof uiWorkspace.startSession !== 'function') {
        throw new Error(tr('runUnavailable'))
      }
      const prompt = [
        `Use the flow_run tool to run the saved Agent Flow Studio flow "${flow.name}" (flow_id: "${flow.id}").`,
        'It runs its agent nodes as subagents and saves per-node output under the flow directory.',
        'After it finishes, report each agent\'s result briefly and the run directory. Reply in the user\'s language.',
      ].join(' ')
      uiWorkspace.startSession(undefined, { prompt, whenDraftExists: 'replace' })
    }

    function apply(ctx) {
      ctx.effect(() => {
        if (typeof document === 'undefined') return undefined
        const style = document.createElement('style')
        style.dataset.plugin = '@local/agent-flow-studio'
        style.dataset.pluginCss = NS
        style.textContent = CSS
        document.head.appendChild(style)
        return () => style.remove()
      }, 'agent-flow-studio: styles')
      ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'agent-flow-studio: dictionaries')
      const t = ctx.locale.bind(NS)
      const inject = () => ({
        openFlowChat: (flow) => runFlowInChat(ctx, t, flow),
      })
      ctx.effect(() => ctx.slots.inject('main', () => ctx.slots.register({
        name: 'main',
        key: PANEL_ID,
        locale: NS,
        inject,
      }, StudioPage)), 'agent-flow-studio: main panel')
      ctx.effect(() => ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
        name: 'sidebar.panellist',
        id: PANEL_ID,
        order: 20,
        locale: NS,
        label: () => t('panel'),
      }, SidebarIcon)), 'agent-flow-studio: sidebar entry')
    }

    return {
      inject: ['slots', 'locale'],
      apply,
    }
  },
})
