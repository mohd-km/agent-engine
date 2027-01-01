# Multi-Node Agent Engine

Run tasks with your coding agents on your computer or a cloud worker. The engine reads the request first and picks a tier, an engine and a machine. You can see that decision before the task runs.

[Try the browser demo](https://engine.mohammed-km.in) · [Project directory](https://www.mohammed-km.in/projects)

## Quickstart

Requires Node.js 22 or newer. To run tasks, install and sign in to at least one supported coding command-line tool. A cloud worker is optional. There are no package dependencies.

```bash
git clone https://github.com/mohd-km/agent-engine.git
cd agent-engine
npm run setup
node src/cli.js plan "How many files changed?"
node src/cli.js run "Analyse this project's architecture"
```

Setup detects installed tools and asks where you want tasks to run. It writes `.env` and `nodes.json` and asks before it replaces either file. To inspect installed tools without writing configuration, run `node src/setup.js --non-interactive --check`. Examples below invoke `node src/cli.js` directly; run `npm link` if you want the `agent-mesh` command on your `PATH`.

## The four routing gates

1. **Tier.** Short lookups and simple transformations use Fast. Analysis and work with dependent steps use Think. Add background with repeatable `--context` flags.
2. **Engine.** Name Claude Code, Codex, Gemini, OpenCode or Antigravity to pin the engine. Auto prefers an available CLI suited to the task. Use `--capability code_heavy|visual_ui|long_doc|general` to choose a capability explicitly. `--engine default-order` keeps the configured `CLI_CMD` and the detected tools in their existing order.
3. **Machine.** Auto prefers a cloud worker for portable tasks. Work that requires your PC browser, local desktop or home IP stays on the PC. Pin a task with `--node pc`, `--node cloud` or a configured node ID.
4. **Capacity.** Before dispatch, the scheduler checks capabilities, free memory, workspace disk and open slots. The worker checks its slots again when the request arrives.

```bash
node src/cli.js plan --context "Compare risks in the payment migration" "Take another look"
node src/cli.js plan --mode think --engine claude "Mode: fast. Engine: Codex. Count the files."
node src/cli.js run --node pc "Use Claude Code. Review these changes."
```

Routing instructions in the request take priority over flags. `Mode: auto`, `Engine: auto` and `Node: auto` reset their respective flags. A cloud override conflicts with an explicit PC requirement and stops the task. The `plan` command prints the route and reason before contacting any worker.

## Production safeguards

### Attachments and quoted material

Use `--attachment notes.csv` alongside your prompt. Agent Engine checks filenames and supplied media types. It reads up to 4 KB per file for up to six local plain-text, Markdown, CSV, TSV or JSON attachments under the current directory or `ATTACHMENT_ROOT`. Attachments and context excerpts inform the complexity check. Quoted instructions, fenced code and forwarded message blocks cannot set the tier, engine or machine. Attachment previews stay on the submitting machine.

Library callers can pass `attachments: [{ path, name, type }]` and `attachmentRoot` to `classifyIntent`. With no attachment root, classification uses filename and media type only.

### CLI and inference routing

Keep one vendor CLI login per machine. An explicit CLI request only runs that CLI. Use `--engine inference` or `Engine: inference.` for configured inference APIs only. Auto Fast tries eligible local CLIs, then eligible APIs in the Fast bank. Auto Think uses coding CLIs. Empty or malformed API replies and timeouts allow the next eligible provider to run.

Set `SHARED_QUOTA_FILE` on workers to share independent API-provider cooldowns through a filesystem with exclusive creation and atomic rename. The ledger honors a valid `Retry-After` on rate limits or overloads and otherwise holds that API for a minute. CLI sign-in and rate-limit holds stay on the executing machine.

### Cloud and PC routing

A portable Auto job goes to an online PC when an eligible cloud worker reaches its memory or slot limit and no cloud worker accepts the job. A cloud connection failure alone leaves the job undispatched. An unconfirmed dispatch could already be running, so the scheduler stops there. A PC-only installation runs portable tasks locally.

When the PC is offline, a PC-required job is saved in `data/queue` with its placement and capability requirements. For a remote desktop, configure the node with `kind: "pc"`. A PC queue runner can lease the job after reconnecting with `queue.take({ id, kind: "pc", tags })` and complete it with `queue.finish`. The library also accepts a shared `Queue` instance through the scheduler's options. The CLI reports a queued ID. A queue runner is required to replay it.

### Parallel write scopes

Give each engineering writer a concrete `scope`, such as `src/router`, and mark readers with `readOnly: true`. Use one scope convention across a batch and its active writers. For example, use repository-relative paths for a single checkout or `repo:org/project/src/router` for several repositories. Intake rejects overlapping scopes, including a directory and a file inside it, before any worker starts.

Call `planBatch(tasks, { repository, worktreeRoot, activeScopes })` to validate the batch and get detached Git worktree commands pinned to one commit. Use an existing worktree root outside the source checkout. `fanout` gives each writer its plan and reserves the scope for the duration of its callback in that process. The caller runs the worktree command and starts the writer in the assigned directory. A coordinator running across processes supplies active write scopes at intake.

### Universal Context Link

Integrations can call `resolveIntent` with a known `contextId` or pass a read-only `lookupRelatedContext` adapter for Memory Hub's Universal Task Thread. The adapter receives the continuation text and source channel. It returns one clear match as `{ id, taskId, channel }` or returns nothing. The engine includes the matched IDs in `relatedContext`. The link leaves the prompt and route untouched. Private source and target channels are skipped, and an unavailable lookup leaves the task usable.

## Tier-0 deterministic answers and local open-weight offload

Routine operational lookups do not need a coding CLI or paid API tokens. `agent-mesh fast "<query>"` checks deterministic Tier-0 handlers first (`health.json`, `queue/queue.json`, `trail.jsonl`, `todos.json`, `calendar.json`, `deliveries.json`, or custom library `sources`/`handlers`) and returns in under a millisecond with zero tokens. Mutating or diagnostic requests bypass Tier-0 automatically.

For self-contained text tasks such as classification, summarization, extraction, or reformatting, pass `--local-model` (or call `localModelOffload` in the library) to offload to a local OpenAI-compatible open-weight model server (`LOCAL_MODEL_URL`, `LOCAL_MODEL_FAST`, `LOCAL_MODEL_THINK`). High-stakes writing and multi-step code work stay on your frontier coding CLIs.

```bash
node src/cli.js fast "Check sync health"
node src/cli.js fast --local-model "Summarize this changelog into 3 bullets"
```

## Steward safety hooks, output result gate, and 5-signal priority

Three deterministic guards keep unattended runs safe and responsive without extra LLM calls:

- **Pre-tool steward hook (`agent-mesh steward` / `checkPreTool`):** fail-closed PreToolUse gate supporting Claude Code, Antigravity, and generic CLI payloads. Blocks destructive shell commands (`rm -rf /`, `git push --force`, `git push origin main`, `.env` reads, blanket `pkill -f node`) and compiles dynamic `veto_regex` rules from a local `scars.jsonl` ledger (`loadScarVetoes`).
- **Output readback and provenance gate (`agent-mesh gate` / `checkReplyClaims`):** verifies that claimed local file paths exist, are non-empty, and pass `node --check`, and enforces `[W]` (witnessed), `[O]` (owner-ruled), and `[A]` (assumed) provenance tags so `[A]` cannot be used on completion or verification claims.
- **5-signal queue prioritisation (`scorePriority`, `sortQueueByPriority`, `canAdmitPriorityJob`) and prompt deduplication (`dedupePromptBlocks`):** fast express lane for Tier-0/local/read-only work, 4-tier base priority (`P0` urgent through `P3` background), urgency/defer cues, critical-path unblocking, anti-starvation aging (+1 tier per 30 minutes queued, capped at `P1`), reserved interactive slots, and marker-based prompt deduplication across multi-hop runners.

```bash
node src/cli.js steward "git push origin main --force"
node src/cli.js gate "[W] Updated src/cli.js and verified tests"
```

## Light-lane vs heavy-lane load separation

`classifyIntent` and `classifyLane` tag each job as `light` (fast lookups and self-contained text) or `heavy` (Think reasoning, `code_heavy` tasks, and browser/PC jobs). Workers report `loadAvg1m` on `/health` and can configure separate `HEAVY_LOAD_CAP` and `LIGHT_LOAD_CAP` thresholds (or per-node `heavyLoadCap` / `lightLoadCap` values). During load spikes above the heavy cap, heavy jobs overflow to another healthy node or wait safely while light-lane tasks continue running without starving behind heavy builds.

## Execution tiers, quota pulse and text-only separation

Callers ask for an execution tier, never a model name. The engine resolves the model from the live provider catalog when the job starts.

| Tier | Meaning | Model |
| --- | --- | --- |
| `t0_deterministic` | Answered by a script or a saved record | none |
| `t1_fast` | Short lookups and self-contained text | catalog `fast` pick |
| `t2_think` | Reasoning, multi-step and code-heavy work | catalog `think` pick |

```js
import { selectForTier } from './src/index.js';

const choice = await selectForTier(providers, { execution_tier: 't2_think', capability: 'code_heavy' }, {
  probe: account => readQuota(account),           // fresh reading right before the job starts
  resolveModel: (account, mode) => pickFromCatalog(account, mode),
});
// choice: { tier, mode, provider, model, spilled, pulse, skipped }
```

- **Quota pulse.** `selectForTier` calls your `probe` for every eligible account just before a job starts. A slow or failing probe keeps the last known reading and the result is marked `stale`. Headroom is the lower of the 5-hour and weekly windows.
- **Reserve spillover.** Active accounts go first. A reserve account is used only when every active account is below `floorPct` (default 10). `spilled: true` tells you when that happened. If there is no reserve account, the least-used active account still runs the job.
- **Text-only vs tool-capable.** Mark stateless text gateways with `textOnly: true`. Jobs that write files, edit code, use tools or drive a browser (`write`, `browser`, `tools`, `agentic`, or a `code`, `code_heavy`, `browser`, `repo` or `shell` capability) never go to them. `failover({ agentic: true })` applies the same rule.
- **Desktop memory floor.** The scheduler keeps at least 2 GB free on a PC node (`DESKTOP_RAM_FLOOR_BYTES`), on top of any `ramBytes` the job asks for. Cloud nodes use the job's own `ramBytes`.

## Autonomy, parallel front door, review and job controls

Five small building blocks, each usable on its own from `src/index.js`.

### Per-project autonomy gate

Every project is `manual` unless `projects.json` says `autonomy: auto`. A background job for a manual project is refused with code `AUTONOMY_MANUAL`, unless it carries an `approval` reference for that one run. Foreground work always runs. The worker applies the gate to any `POST /run` body with `background: true`.

```js
import { checkDispatch } from './src/index.js';
checkDispatch({ project: 'client-portal', projects, background: true });
// { allowed: false, autonomy: 'manual', code: 'AUTONOMY_MANUAL', reason: 'Project client-portal is manual. ...' }
```

### Front door and parallel spawning

`decompose(request)` splits a numbered list, or parts joined by `;` and `then`, into subtasks. Each gets a lane: `code`, `write`, `browse` or `text`. Parts that start with "then" wait for the part before them; `waves(subtasks)` groups the rest to run together.

`planParallelSpawn(subtasks, { accounts, nodes, probe })` plans one wave across cloud and PC nodes:

- **One live quota pulse** for the whole batch, right before spawning. A slow probe keeps the last reading and is marked stale.
- **Reserve spillover.** `perAccountLimit` (default 2) stops one account taking the whole batch. When main accounts are busy or low, work spills to `reserve` accounts.
- **Text-only exclusion.** A text-only API never takes `code`, `write` or `browse` work. If nothing else is free, the subtask is blocked, not downgraded.

### Cross-harness diff review and stuck-agent rescue

`buildReviewPacket({ diff, author, reviewers })` sends a diff to a reviewer from a different harness than the author. The reviewer is read-only and gets a sceptical brief. Diffs up to 12,000 characters go inline; larger ones include a safe `git diff` command so the reviewer collects them itself. `parseReview(reply)` fails closed: an unreadable reply or any high-severity finding means `changes`.

`detectStuck(job)` flags a job with no progress for 10 minutes or the same error 3 times. `buildReviewPacket({ mode: 'rescue', errors })` hands the work so far to the second harness for a root cause and the smallest next step.

### Mid-flight job controls

`createJobControls()` gives `steer` (add a note to a live job), `cancel`, `retry` (with a limit), `switchMachine` (cloud to PC or back, restarting from the last checkpoint) and `diff`. `createJobControlHandler(controls, { token })` exposes them over HTTP behind a bearer token:

| Route | Action |
| --- | --- |
| `GET /jobs/:id` | Job state and history |
| `GET /jobs/:id/diff` | Diff with inline or self-collect sizing |
| `POST /jobs/:id/steer` | `{ "note": "..." }` |
| `POST /jobs/:id/cancel` | Cancel a queued or running job |
| `POST /jobs/:id/retry` | Requeue a failed or cancelled job |
| `POST /jobs/:id/switch` | `{ "machine": "cloud" \| "pc" }` |

### Friction-to-repair scanner

`scanFriction(events)` reads an event log with plain code and zero tokens. It groups repeated failures by a normalised signature (numbers, IDs and paths removed), and turns each cluster of 3 or more into a repair proposal, such as raising a timeout, refreshing a credential or backing off before a rate limit.

## 7-day execution-trail loop auditor

`agent-mesh audit` scans the trailing 7 days of JSONL execution-trail logs with zero LLM tokens. It counts queue load-holds, ranks agent runs by project, and groups repeated outcome signatures. Any agent loop that repeats 3 or more times in 7 days is flagged for promotion to a zero-token script or a local open-weight model.

```bash
node src/cli.js audit --days 7 --trail data/trail.jsonl --markdown
```

## Optional cloud worker

On a machine with Node.js and a coding tool, configure a strong `WORKER_TOKEN` and set `WORKSPACE` to the directory where jobs should run. You can set `WORKER_CONCURRENCY` and `WORKER_PORT` to change the defaults.

```bash
npm run worker
```

The worker listens on loopback by default. To connect over Tailscale, bind `WORKER_HOST` to the machine's Tailscale address. For public access, put the worker behind an HTTPS reverse proxy. Share its token only with trusted clients. Anyone with the token can submit coding tasks in the worker's workspace.

On your PC, rerun setup and enter the worker URL and token, or use `nodes.example.json` as a guide. The scheduler checks free memory and open slots before dispatch. Jobs have a general free-memory floor of 512 MB, configurable with `MIN_FREE_RAM_MB`. A desktop node always keeps 2 GB free on top of that. CLI blueprints can require more free RAM and free disk. Library callers can pass `ramBytes` and capability `tags`.

The worker exposes `GET /health` and authenticated `POST /run`. It uses its own `WORKSPACE` for every request. Set `NODES_CONFIG` to choose a different node file.

## Demo and tests

`npm run demo` simulates routing, rate-limit failover, parallel jobs and recovery after a worker stops reporting. It uses no credentials. `npm test` runs the classifier, scheduler and worker tests. `npm run build` checks the showcase JavaScript and local asset imports.

![Desktop preview](docs/screenshot-desktop.png)

```mermaid
flowchart LR
  A["Task, flags and optional context"] --> B["Auto-router and complexity classifier"]
  B --> C["Resolve Fast or Think, engine and placement"]
  C --> D{"Check free memory and worker slots"}
  D -->|Eligible PC has room| E["Run on PC"]
  D -->|Cloud selected and available| F["Run on cloud worker"]
  D -->|PC required and offline| I["Queue for the PC"]
  D -->|No eligible machine has room| H["Report capacity error"]
  E --> G["Return task result"]
  F --> G
```

## 3-layer Engine (`NODES` / `AGENTS` / `INFERENCE`)

**Nodes.** Register and edit nodes with JSON specs. Local nodes run in the current process. Cloud and remote PC nodes use an HTTP worker URL. SSH host, user and port are metadata. Declared RAM and disk describe the machine. Scheduling uses live free RAM and free workspace disk instead.

```bash
node src/cli.js node add cloud-a --spec ./new-node.json
node src/cli.js node edit cloud-a --spec ./node-changes.json
```

The spec accepts a stable lowercase ID, `kind` (`local`, `pc` or `cloud`), matching `role` (`desktop` or `server`), `url`, `host`, `ssh`, `concurrency`, `ramGb` and `diskGb`. Use `tokenEnv` to reference the worker token in the environment. See [nodes.example.json](nodes.example.json). Edit specs can contain just the fields you want to update.

**Agents.** Run provisioning on the machine that will execute the CLI. The example Codex blueprint requires 3 GiB free RAM locally or 4 GiB on a cloud worker, and 10 GiB free workspace disk. Provisioning plans by default. `--apply` uses the official installer if the CLI is missing, checks the local login, then links any selected directories containing `SKILL.md` without replacing existing entries. If sign-in is pending, run `codex login` locally and rerun provisioning.

```bash
node src/cli.js provision codex --blueprints blueprints.example.json
node src/cli.js provision codex --blueprints blueprints.example.json --apply --skill ./skills/review
```

Set `WORKER_KIND=pc` for a remote desktop worker. Cloud workers default to `cloud`. For cloud provisioning set `WORKER_KIND=cloud` or pass `--node cloud`. Set `AGENT_BLUEPRINTS` to the same trusted local blueprint file on the scheduler and workers to override their defaults.

**Inference.** Configure official API credentials in the worker environment. Supported gateway prefixes are `OPENROUTER`, `AI_GATEWAY` (Vercel AI Gateway), `GROQ`, `SAMBANOVA`, `OPENAI_COMPATIBLE` and `CLOUD_NODE`. Each uses `_API_KEY` and optionally `_FAST_MODEL`, `_THINK_MODEL` and `_BASE_URL`. Custom and cloud node endpoints require `_BASE_URL` pointing to an OpenAI-compatible API such as `https://gateway.example/v1`. Native OpenAI Responses supports catalog discovery. Supply explicit role pins for Anthropic and Gemini. Set the Cloudflare Workers AI base URL with `CLOUDFLARE_AI_BASE_URL`. Its credential prefix is `CLOUDFLARE_AI`. NVIDIA NIM uses `NVIDIA`. For Ollama, set `OLLAMA_URL` or `OLLAMA_DISCOVER_MODELS=1` to discover local models, including Qwen, via `/api/tags`. Existing `OLLAMA_MODEL` and `OLLAMA_THINK_MODEL` pins still work.

### Fast and Think Token Banks

Auto mode keeps bounded reads and transformations on Fast and selects Think for more involved work. An explicit mode remains available. The API banks rotate independently across eligible providers, including when a worker handles simultaneous jobs. The Fast bank never borrows a Think model to answer a simple request. A rate limit cools down that provider's role family, leaving its other role available. A rejected API key cools down both roles.

A gateway with no model pins discovers text-capable models through its official `/models` endpoint. Set `_DISCOVER_MODELS=1` to discover an unpinned role, or `0` to disable discovery. Explicit model IDs take precedence. Catalog metadata and optional local measurements determine each role. The catalog is cached for 15 minutes per worker, with the last successful list available if a refresh fails.

Give a gateway a monthly grant by setting `<PREFIX>_FREE_CREDIT_TOKENS` to the remaining tokens and `<PREFIX>_FREE_CREDIT_EXPIRES_AT` to a UTC timestamp such as `2030-02-01T00:00:00Z`. The two banks use a shared grant balance when they use the same gateway and prioritize the soonest expiry with enough estimated headroom. The worker reserves an estimate before dispatch, reconciles it with reported usage when available, and rotates among equally eligible gateways. Refresh the grant at the start of each month. The balance is process-local, so account for usage across workers and restarts when setting it. Provider billing and spending limits remain authoritative.

Use `agent-mesh run --engine inference "Summarize this release note"` to try the API path. Regular Auto routing retains its local CLI and deterministic-read behavior.

```bash
node src/cli.js run --engine inference --mode fast "Summarize this release in two lines"
```

The standalone Inner Token Bank and Adaptive Swarm helpers remain available to [Agent Council](https://council.mohammed-km.in) integrations. Their sample telemetry is separate from CLI selection and gateway cooldowns.

### How routing decisions work

The Dual Token Bank uses two concentric round-robin rings. Each ring has its own cursor over the ordered provider IDs in `frontier_pool`. Workers sharing a quota ledger lock that bank briefly at admission and record the winning provider on completion. Active seats take priority over reserve seats, even when a reserve seat has expiring credits.

- **Model selection.** `selectCatalogModels` builds a Pareto frontier from quality, latency and price. A model falls off the frontier if another matches or beats every measure and improves at least one. Supply numeric `quality`, `latencyMs`, `generation` and `flagship` metadata where available. A strictly newer flagship can lead Think unless its observed median token use exceeds 1.5 times the standard baseline. Same-generation premium tiers stay out. Pass measurements as `telemetry[modelId].medianBurnTokens`. No model names are built into the selector.
- **Quota.** `quotaFamily(provider, model, catalog)` resolves model bases from catalog roles and ordered aliases. A shared family can cover multiple roles. Optional automatic Think promotion requires at least 40% remaining in an exact, unheld active Think family. Explicit Fast and Think choices take precedence.
- **Quality.** Run `agent-mesh token-bank --spec catalog.json` with a local object mapping provider IDs to model arrays. Mark each tool-capable model with `tools: true` and `agentic: true`. OpenCode runs in the selected workspace. Stateless helpers stay outside agentic chains. Pass local events to `scoreInnerTokenBankTelemetry` and supply the resulting scorecard to the router. A clean first-pass rate below 85% excludes a route. The Cloudflare Workers AI adapter normalizes null tool-call content in supplied history. NVIDIA NIM JSON mode requests a JSON object and disables thinking.
- **Accounts.** The three states are `active`, `reserve` and `locked`. The legacy input `off` maps to `locked`. Set `AGENT_ACCOUNTS` to a trusted local JSON array of records keyed by provider ID or `cli:<name>`. Either `owner_locked: true` or `subscription_policy: "owner_locked"` blocks checks, changes, provisioning and routing. Profile updates require both harness and subject to match.

For a zero-token daily check, schedule the following command against a local account file and a local status snapshot.

```sh
agent-mesh --shared-watch accounts.json --spec observations.json
```

Only records with `subscription_policy: "shared_watch"` participate. Use a snapshot keyed by account ID with a current `at` timestamp in Unix milliseconds and a `status` of `expired` or `renewed`. The hook processes each seat once per UTC day. Expiry locks it with `subscription_status: "dormant"`. Renewal needs `verified: true` and a new future end date if the seat had an expiry. A reserve seat returns to reserve. The command reads no login data and makes no network calls.

## Ecosystem

Agent Engine grew out of the [Digital Brain Architecture](https://brain.mohammed-km.in), which keeps memory, rules and project state in a portable Markdown folder. You can install the engine on its own.

| Component | What it does in the system | Interactive Prototype | Open-Source Repo |
|---|---|---|---|
| **Digital Brain Architecture** | Core portable Markdown memory, routing, and dual-platform architecture | [brain.mohammed-km.in](https://brain.mohammed-km.in) | System architecture |
| **Multi-Node Agent Engine** **(this repo)** | Multi-node scheduling, local CLI provisioning and inference failover | [engine.mohammed-km.in](https://engine.mohammed-km.in) | [mohd-km/agent-engine](https://github.com/mohd-km/agent-engine) |
| **Agent Council** | Stateful specialist council and Level 1-4 Adaptive Swarm Ladder with optional headroom telemetry | [council.mohammed-km.in](https://council.mohammed-km.in) | [mohd-km/agent-council](https://github.com/mohd-km/agent-council) |
| **Agent Intent Router** | Classifies requests before they reach an agent | [router.mohammed-km.in](https://router.mohammed-km.in) | [mohd-km/agent-intent-router](https://github.com/mohd-km/agent-intent-router) |
| **Personal Agent Memory Hub** | Daily one-page hub for tasks, 5-type inline approvals, and multi-agent job tracking | [hub.mohammed-km.in](https://hub.mohammed-km.in) | [mohd-km/memory-hub](https://github.com/mohd-km/memory-hub) |
| **Deep Research Report Desk** | Report-first research workspace with inline SVG charts to ingest new ideas into your brain | [desk.mohammed-km.in](https://desk.mohammed-km.in) | [mohd-km/research-desk](https://github.com/mohd-km/research-desk) |
| **Software Build Pipeline** | Staged Idea -> Spec -> Approve -> Build -> Verify cockpit for software projects | [builder.mohammed-km.in](https://builder.mohammed-km.in) | [mohd-km/build-pipeline](https://github.com/mohd-km/build-pipeline) |
| **Personal Network and People Graph** | Human-first personal CRM for circles, warm intro paths, meeting prep, and opportunities | [people.mohammed-km.in](https://people.mohammed-km.in) | [mohd-km/people-network](https://github.com/mohd-km/people-network) |
| **Telegram Agent Control Desk** (optional) | Optional standalone mobile chat with allowlist auth, inline Approve and Decline buttons and briefings. The engine runs fully without it. | [telegram.mohammed-km.in](https://telegram.mohammed-km.in) | [mohd-km/telegram-agent](https://github.com/mohd-km/telegram-agent) |
| **Call Agent (Voice Agent Bridge)** | Three-lane PSTN phone assistant with owner, guest, and outbound lanes plus unified call + WhatsApp contact memory | [call.mohammed-km.in](https://call.mohammed-km.in) | [mohd-km/voice-agent-bridge](https://github.com/mohd-km/voice-agent-bridge) |
| **Live Voice Assistant** | Direct browser-to-ElevenLabs WebRTC orb with standing token pool prefetch, hardware AEC barge-in, and warm workers | [talk.mohammed-km.in](https://talk.mohammed-km.in) | [mohd-km/live-voice-assistant](https://github.com/mohd-km/live-voice-assistant) |

## Configuration

Every setting lives in `.env` (copy `.env.example`) or in small JSON files next to it. Nothing in the package points at a personal path, account, address or machine name. The main settings:

| Setting | Purpose |
| --- | --- |
| `CLI_CMD` | Preferred coding tool command. Setup fills this in. |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, gateway keys | Optional API providers. Each `*_FAST_MODEL` and `*_THINK_MODEL` is a runtime choice; code never names a model. |
| `NODES_CONFIG` | Machines that can run work (see `nodes.example.json`). |
| `AGENT_ACCOUNTS` | Account states: `active`, `reserve`, `off` or `locked`. |
| `PROJECTS_CONFIG` | Per-project autonomy (see `projects.example.json`). Unlisted projects are manual. |
| `INFERENCE_POLICY` | JSON map of provider ID to `active`, `reserve` or `off`. |
| `WORKER_TOKEN`, `WORKER_HOST`, `WORKER_PORT`, `WORKER_CONCURRENCY`, `WORKER_KIND` | Optional cloud or PC worker. |
| `AGENT_RUNTIME_MODULE` | Trusted local module for provider switches and read-only sources. |

### Local runtime options

Set `AGENT_RUNTIME_MODULE=./runtime.mjs` to load a trusted local module for provider enable/disable state and read-only sources. Keys and API models still come from the environment.

```js
export default {
  providerStates: { 'cli:gemini': false, groq: false },
  readSources: { health: { status: 'ok' } }
};
```

Standalone reads such as `show my tasks` and `sync health` can use local sources before selecting a provider. Library integrations can use `WarmWorkerPool` with adapters that implement `openWorker()` and return an object with `run(prompt, tier, options)` and optional `close()`.

## Connecting with sibling tools

- [Memory Hub](https://github.com/mohd-km/memory-hub) can use this engine as an HTTP worker. Start `npm run worker` with `WORKER_TOKEN`, then configure the hub's `NODES_CONFIG` with a node URL and matching `tokenEnv`. The hub reads `GET /health` and sends `POST /run` with `{ "prompt": "...", "mode": "fast" }`.
- [Agent Intent Router](https://github.com/mohd-km/agent-intent-router) produces the work packet. Run `agent-intent-router --pack --function build --project sample "Review the tests"`. Pass its `objective` as `prompt` and `tier` as `mode` to the worker. Include only authorized packet fields in the prompt.
- [Discord Agent](https://github.com/mohd-km/discord-agent) can run `agent-mesh` through a local executable wrapper. Set `AGENT_RUNNER=cli` and `AGENT_CLI_ENGINE=agent-mesh-discord`. Put `exec agent-mesh run -- "$1"` in an executable shell script named `agent-mesh-discord` on your PATH.
- [Input Engine](https://github.com/mohd-km/input-engine) exposes a `createHttpAdapter({ endpoint })` hook. At the endpoint in your trusted host adapter, map `request.text` to the worker's `prompt`, forward approved `request.context` in the prompt with `hasContext: true`, then emit a `delta` event containing the worker's `result` followed by a `done` event. Keep the bearer token on the server.

### Local policy and costs

`INFERENCE_POLICY` is a JSON object keyed by provider ID. Each value is `active`, `reserve` or `off`. For example, `{"groq":"reserve","openrouter":"off"}` puts Groq behind active providers and omits OpenRouter from discovery and child credentials. Changes through `setupProvider` update the supplied environment for the current process. Removal disables routing without deleting stored credentials.

`summarizeCosts({ agents, nodes, inference })` totals unrounded amounts before converting to whole currency units. It caches the ECB cross rate in `data/fx-rate-cache.json` and keeps the last usable quote offline. The static demo uses a fixed sample rate. Desktop sync, custom account storage and VM start and stop operations use caller-supplied adapters.

MIT license.
