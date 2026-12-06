# Agent Flow Studio

A visual IDE for designing agent flows in DeepSeek Harness, and a runner that
executes a saved flow as a DAG of subagents.

- **Canvas editor** in the Web GUI: drag agent cards, connect them with arrows.
  Agents with no pending upstream run **in parallel**; an agent waits for
  **every** upstream agent it is connected from.
- **Per-agent README**: every agent owns a role document, saved as
  `agents/<id>/README.md` inside the flow folder and used as that agent's
  instructions when the flow runs.
- **Per-agent permissions by capability**: choose what the agent may do — read,
  write files, execute commands, use the network, delegate, plan, present — with
  one-click presets (read-only / read+web / read+write / read+write+run / all) or
  fall back to a raw allow/deny tool list. Installed on the spawned child agent
  before its first prompt and enforced by an execution guard, so it also covers
  tools the agent preset mounts. Hovering a tool name in the raw list shows that
  tool's description.
- **Per-agent output format**: plain text, Markdown, or a JSON object with an
  optional JSON schema (collected through the subagent `structured_output` tool).
- **Per-connection feeding**: each arrow chooses what the upstream agent hands to
  the downstream agent — `full` output, a short `summary`, its `structured` JSON,
  or `none` (ordering only).
- **Specialist templates**: a template library under `$DSH_HOME/agent-flows/.templates`.
  Each template carries a role README, tool permissions, and an output format.
  The editor's **Templates** tab lists them, edits them, and drops one into the
  current flow as an agent node. Six starter specialists ship on first install
  (researcher, analyst, writer, reviewer, implementer, tester) and are ordinary
  editable templates.
- **Human approval gate**: a content write makes the flow a *draft*. Drafts cannot
  be run by the toolbar or by `flow_run`; the user reviews/edits the flow in the
  panel and presses **Approve**. Only an approved flow is runnable. Flows created
  before this gate carry no review field and still count as approved.
- **Task brief**: the flow holds a `brief` (the original task README text) that is
  prepended to every node prompt at run time, so a run keeps the full task context.
- **Node execution mode**: by default every node runs as an **independent top-level
  Session** — its own conversation, its own session id, delegation depth 0, so it
  may spawn its own subagents. Switch a flow to **one-shot subagents** to run nodes
  as children of the calling session instead (cheaper, cannot delegate further).
- **Run**: the toolbar Run button (enabled only for an approved flow) opens a fresh
  chat session with a prepared `flow_run` instruction; press Enter and the agent
  runs the flow. The flow folder keeps one Markdown file per node (with the node
  session id) and a `run.json` summary per run; independent node Sessions are
  persisted as normal sessions.
- **Auto-save and draft recovery**: canvas edits save automatically after a short
  pause (README files included), and the in-browser draft is backed up so leaving
  the panel or reloading offers the unsaved draft back. Save / Refresh remain
  explicit actions.

## Design a flow from a task README (agent-assisted)

Use the bundled **agent-flow-design** skill (`~/.dsh/skills/agent-flow-design`):

1. Open a new chat session and give the agent the task README (a path, an `@`
   reference, or pasted text), then ask it to design the flow — or invoke the
   skill directly (`/agent-flow-design`).
2. The agent reads the README, lists the specialist templates with
   `flow_templates`, picks the ones it needs, specializes their READMEs for the
   task, and connects them into a parallel/serial DAG.
3. It saves the design with `flow_design` as a **draft** and tells you the flow id
   and directory. It does **not** run anything.
4. Open **Agent 流程** in the left sidebar, select the draft, review or edit the
   agents/edges/output formats, then press **批准 (Approve)**.
5. Tell the agent it is approved (or press **Run** in the panel). `flow_run` only
   accepts approved flows; a draft is refused with an explicit message.

The agent can revise a design at any time by calling `flow_design` with the same
`flow_id`; that reopens the review gate.

## Quick start

1. Open the left sidebar and click the **Agent flows** entry (flow-graph icon); the
   IDE opens in the main column.
2. Press **New flow**, then **Add agent** once per agent you want — or open the
   **Templates** tab and use **Add to flow** on a specialist.
3. Press **Connect**, click the source card, then the target card. Independent
   chains left unconnected run in parallel; a card with several upstream arrows
   waits for all of them.
4. Click a card to edit its README, tool permissions, and output format in the
   inspector. Click an arrow to choose its feed mode. Click empty canvas to edit
   the flow name, parallel limit, and see recent runs.
5. Press **Save**: `flow.json` and one `README.md` per agent are written.
6. Press **Run**: a new chat session opens with the run instruction in the
   composer; press Enter and the agent calls `flow_run`. You can also ask the
   agent in any chat: "list my agent flows and run `<name>`".

Two example flows (`demo-parallel-review`, `guard-probe`) may already exist in
your store if it was seeded during installation tests; they can be edited or
deleted from the IDE.

## Where it lives

- Left sidebar: the **Agent flows** panel entry (flow-graph icon) opens the IDE in
  the main column.
- Storage: `$DSH_HOME/agent-flows/` (override with the plugin row's `config.root`):

  ```
  .templates/<id>.json   # reusable specialist templates
  <flow-id>/
    flow.json            # the flow definition (single source of truth)
    README.md            # flow overview
    agents/<id>/README.md
    runs/<run-id>/
      run.json
      <agent-id>.md      # prompt + output of that node
  ```

- Model tools:
  - `flow_templates` — list specialist templates (id, README, permissions, output)
  - `flow_design` — save/update a **draft** flow from templates or custom agents
  - `flow_list` — list flows with their review state
  - `flow_run` — execute an **approved** flow and return a per-node report

## Flow document

```json
{
  "schemaVersion": 1,
  "id": "content-review-a1b2",
  "name": "Content review",
  "description": "Research in parallel, then write one brief.",
  "brief": "Original task text handed to every node at run time.",
  "concurrency": 3,
  "agents": [
    {
      "id": "researcher-a",
      "name": "Researcher A",
      "template": "researcher",
      "readme": "# Researcher A\nCollect the facts...",
      "permissions": { "mode": "capability", "capabilities": ["read", "network"] },
      "output": { "format": "json", "schema": { "type": "object", "properties": { "brief": { "type": "string" } }, "required": ["brief"] } },
      "position": { "x": 100, "y": 100 }
    }
  ],
  "edges": [
    { "id": "edge-1", "from": "researcher-a", "to": "writer", "feed": "summary" }
  ],
  "review": { "status": "draft" }
}
```

- `permissions.mode`: `"all"` (no restriction), `"capability"` (capability groups),
  `"allow"`, or `"deny"` (raw tool names).
- `edge.feed`: `"full"`, `"summary"`, `"structured"`, or `"none"`.
- `execution`: `"session"` (default, independent node Sessions that may delegate)
  or `"subagent"` (one-shot child workers).
- The editor validates ids, duplicate agents, dangling edges, and cycles on save.

## Execution semantics

1. Nodes are grouped into layers by dependency. Layer members run concurrently up
   to `concurrency` (1–8).
2. Each node runs with the node's README plus upstream feeds as its prompt:
   - `execution: "session"` (default): a fresh top-level Session created through
     the Web host's Session controller, with the parent's cwd/workspace and
     composed agent preset (so its tool catalog is the deployed one). It has its
     own conversation and delegation depth 0. It receives the parent Session's
     Team ("Team agents") mode — `sessionTeamMode: "inherit" | "on" | "off"`,
     default `inherit` — so Team guidance and tools are available and the node
     can spawn subagents of its own; the `delegate` capability also exposes the
     Team task-board tools. The runner drives one turn, joins any
     subagent tree work, and captures
     the final message; the node Session stays live and visible in the sidebar,
     and you can open, inspect, or continue it.
     Each run creates a real project subfolder
     `<project>/.agent-flow-runs/<flow>-<YYYYMMDD-HHmmss>`, registered as its own
     Workspace titled `<project> / <flow> / <MM-DD HH:mm>` and ordered directly
     below the project folder. That reads like a nested subfolder and contains
     exactly this run's node Sessions. Node Sessions are renamed to
     `<node id> · <role name>` and given the parent project as their effective
     working directory (the run folder stays their durable cwd, and the project
     is registered as an extra writable root). Old run folders are pruned after
     `maxRunFolders` runs (default 8, configurable on the plugin row); the run
     root carries a `.gitignore` so runs do not pollute the repository.
   - `execution: "subagent"`: a one-shot child of the calling session (provider
     `spawn`, falling back to `fork`), delegation depth 1, disposed after capture.
3. A JSON node must submit its object through `structured_output`; a missing
   capture fails that node.
4. Capability permissions expand to tool groups at run time: `read` →
   read/glob/grep/read_image, `write` → write/edit, `execute` → bash/pwsh,
   `network` → web_search/web_fetch, `delegate` → subagent tooling, `plan` →
   todo/goal/schedule tools, `present` → present. `structured_output` is always
   allowed for a JSON node.
4. In session mode a JSON node returns the JSON object as its final message; the
   runner parses it and stores it as the node result (the schema is included in
   the prompt as the expected shape). In subagent mode the JSON object arrives
   through the `structured_output` tool instead.
5. A failed node blocks its dependents (they are reported as skipped); unrelated
   branches keep running. Each child activation is disposed after its result, so
   long flows do not exhaust the subagent capacity.
5. Aborting the tool call cancels the run; the run record is still written.

## Limits worth knowing

- Approval is a human action: no model tool approves a flow. Editing an approved
  flow (any save) turns it back into a draft, so a changed flow is reviewed again.
- The native sidebar nests one level (workspace folder → sessions); it cannot show
  a folder inside a workspace. Each run therefore gets its own Workspace folder
  ordered right below the project, which is the closest native approximation of a
  task subfolder.
- In session mode the live node agent is disposed after its result is captured;
  the Session log stays on disk. A JSON node's schema is prompt guidance there —
  the runner enforces valid object JSON, not every schema keyword.
- Template JSON-output schema is edited as JSON text in the Templates tab; the
  flow editor offers the same editor per agent node.
- Permission lists are enforced when the child calls a tool (an execution guard on
  the child scope). The child still sees its preset's full tool catalog, so a
  model can attempt a forbidden call and get a rejection; a narrower catalog would
  need a different agent preset, which this editor does not compose.
- The permission editor lists the tools of a live Agent (normally the current chat
  session); with no live agent it falls back to the deployment-wide tool view.
- Feeds truncate very long upstream text (full: 12 000 chars, summary: 1 200) so
  one node cannot silently overflow the next prompt.
- The Run button prepares an unsent chat message; the user presses Enter. Running
  the flow keeps using the calling session's model, workspace, and sandbox.
- Flow folders are plugin-owned data, not workspace files: point `config.root`
  elsewhere to keep them inside a project.
