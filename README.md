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

Setup detects installed tools and asks where you want tasks to run. It writes `.env` and `nodes.json` and asks before it replaces either file. To inspect installed tools without writing configuration, run `node src/setup.js --non-interactive --check`.

## The four routing gates

1. **Tier.** Short lookups and simple transformations use Fast. Analysis and work with dependent steps use Think. Add background with repeatable `--context` flags.
2. **Engine.** Name Claude Code, Codex, Gemini or Antigravity to pin the engine. Auto prefers an available CLI suited to the task. Use `--capability code_heavy|visual_ui|long_doc|general` to choose a capability explicitly. `--engine default-order` keeps the configured `CLI_CMD` and the detected tools in their existing order.
3. **Machine.** Auto prefers a cloud worker for portable tasks. Work that requires your PC browser, local desktop or home IP stays on the PC. Pin a task with `--node pc`, `--node cloud` or a configured node ID.
4. **Capacity.** Before dispatch, the scheduler checks capabilities, free memory and open slots. The worker checks its slots again when the request arrives.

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

### Shared quota, local sign-in

Set `SHARED_QUOTA_FILE` on both nodes to the same file on a filesystem that supports exclusive file creation and atomic rename. Rate limits and reported overloads (HTTP 503 or 529) put that account on hold until the retry time, or for one minute when none is supplied. Every node using the ledger sees the hold. Use the same account ID for the same provider account across nodes. Sign-in failures create a short hold in the worker's own process memory. Library providers can declare `capabilities`, `lastResort` or `optInOnly`. Auto promotes one eligible capability match, keeps other providers in order, and leaves reserve providers at the end. Opt-in providers require an explicit engine or account ID.

### Fast retries

If a Fast account fails, returns an empty reply or requires a missing recipe, the worker tries the next eligible Fast account. It reports failure when the Fast list is exhausted. A named engine limits retries to that engine. Coding tools keep their configured models and reasoning settings. With Auto and no installed coding CLI, configured API providers can handle Fast requests. Provider charges may apply.

Worker integrations can supply `fastAccounts` to `createWorker` or `executeJob`. Each account has an `id` and `run(prompt, tier, { recipe })`. Set `engine` to make the account eligible for a named route, and set `requiresRecipe` if it needs `job.recipe`.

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

## 7-day execution-trail loop auditor

`agent-mesh audit` scans the trailing 7 days of JSONL execution-trail logs with zero LLM tokens. It counts queue load-holds, ranks agent runs by project, and groups repeated outcome signatures. Any agent loop that repeats 3 or more times in 7 days is flagged for promotion to a zero-token Tier-0 script or a Tier-1 local open-weight model.

```bash
node src/cli.js audit --days 7 --trail data/trail.jsonl --markdown
```

## Optional cloud worker

On a machine with Node.js and a coding tool, configure a strong `WORKER_TOKEN` and set `WORKSPACE` to the directory where jobs should run. You can set `WORKER_CONCURRENCY` and `WORKER_PORT` to change the defaults.

```bash
npm run worker
```

The worker listens on loopback by default. To connect over Tailscale, bind `WORKER_HOST` to the machine's Tailscale address. For public access, put the worker behind an HTTPS reverse proxy. Share its token only with trusted clients. Anyone with the token can submit coding tasks in the worker's workspace.

On your PC, rerun setup and enter the worker URL and token, or use `nodes.example.json` as a guide. The scheduler checks free memory and open slots before dispatch. Jobs require 512 MB of free memory by default. Set `MIN_FREE_RAM_MB` to change that. Library callers can pass `ramBytes` and capability `tags`.

The worker exposes `GET /health` and authenticated `POST /run`. It uses its own `WORKSPACE` for every request. Set `NODES_CONFIG` to choose a different node file.

## Demo and tests

`npm run demo` simulates routing, rate-limit failover, parallel jobs and recovery after a worker stops reporting. It uses no credentials. `npm test` runs the classifier, scheduler and worker tests.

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

The engine organizes compute, subscription accounts, and inference APIs into three explicit layers (`createNodeRegistry`, `createAccountLifecycle`, `createEngineSnapshot`):

- **`NODES` (permanent primary naming + secondary slots):** Built-in primary nodes keep permanent names (`mkm-cloud` for the primary server and `mkm-pc` for the desktop node). Secondary cloud or desktop slots append `mkm-cloud · cloud-b`, `cloud-c`, or `mkm-pc · pc-b`. Secondary cloud nodes register `OFF` ($0/hr spend until explicitly switched on) with auto-idle shutdown timers, and PC backup activation is refused while `mkm-cloud` is healthy.
- **`AGENTS` (account lifecycle):** Accounts support add (entering `pending_sign_in` until sign-in finishes), rename, sign-in verification, 3-state routing policy (`Active`, `Reserve`, `Off`), automatic plan expiry via ISO `ends` dates (`checkAutoExpiry`), and reactivation back through fresh sign-in.
- **`INFERENCE` (OpenCode Inner Token Bank):** 13 providers and 27 curated models across Tier 1 free APIs + local Ollama, Tier 2 monthly free-credit gateways, and Tier 3 capped prepaid reserves (`summarizeInnerTokenBank`, `selectInnerTokenBankRoute`). Tracks 14-day exponential decay telemetry, auto-quarantines models for 6 hours after 3 consecutive failures, enforces quality floors on heavy coding, and computes Inner Dynamic Pressure Modes (`abundant`, `tight`, `scarcity`).

## Zero-copy-paste autonomous provider onboarding

`createOnboardingController` provides an `Auto | Manual` toggle across `+Add Node`, `+Add Agent`, and `+Add Inference API`:

1. **Tier 1 (`cli_check`):** Deterministic 0-token CLI and environment check (`hcloud`, `oci`, `gcloud`, `doctl`, `wrangler`, `vercel`, or existing secret references).
2. **Tier 2 (`pc_browser`):** Silent background browser automation on `mkm-pc` to generate or verify credentials without manual copy-paste.
3. **Tier 3 (`waiting_human` OTP / Done auto-resume):** Pauses only on genuine hard gates (`2FA/OTP`, `CAPTCHA`, `KYC`, `login_required`, `billing_confirmation`), links a Waiting task ID, and auto-resumes when the owner replies with an OTP or taps Done via `resume({ waitingTaskId, note, done })` without persisting raw secrets or OTP codes to disk.

## Live quota headroom feed and Level 1-4 Adaptive Swarm Ladder

`computeQuotaHeadroomFeed` aggregates active subscription pool headroom (`high` >= 40%, `moderate` 20-39%, `low` < 20%) and feeds `selectAdaptiveSwarmLevel` for the [Agent Civilization](https://civilization.mohammed-km.in) Level 1-4 Adaptive Swarm Ladder:

- **Level 1 (`single_fast`):** Focused single-scope tasks and lookups.
- **Level 2 (`parallel_swarm`):** Disjoint parallel workstreams across healthy nodes.
- **Level 3 (`mini_civilization`):** Bounded multi-angle synthesis (`advocate`, `skeptic`, `operator`, `synthesizer`). Auto-downgrades to Level 1 when max active subscription quota drops below 20%.
- **Level 4 (`deep_solver_swarm`):** Independent solvers plus adversarial verification for frontier technical problems. Runs full 2-round swarm at >=40% headroom, compresses to 1 round at 20-39%, and auto-downgrades to Level 1 below 20%.

```bash
node src/cli.js token-bank
node src/cli.js headroom "Prove the optimal scheduling bound and verify edge cases"
```

## Ecosystem

Agent Engine grew out of the [Personal Operating System](https://brain.mohammed-km.in), which keeps memory, rules and project state in a portable Markdown folder. You can install the engine on its own.

| Component | What it does in the system | Interactive Prototype | Open-Source Repo |
|---|---|---|---|
| **Personal Operating System Architecture** | Core portable Markdown memory, routing, and dual-platform architecture | [brain.mohammed-km.in](https://brain.mohammed-km.in) | System architecture |
| **Multi-Node Agent Engine** **(this repo)** | 3-layer `NODES`/`AGENTS`/`INFERENCE` engine, autonomous onboarding, Inner Token Bank, and quota headroom feed | [engine.mohammed-km.in](https://engine.mohammed-km.in) | [mohd-km/agent-engine](https://github.com/mohd-km/agent-engine) |
| **Agent Civilization** | Stateful specialist council and Level 1-4 Adaptive Swarm Ladder powered by the engine's live quota headroom feed | [civilization.mohammed-km.in](https://civilization.mohammed-km.in) | [mohd-km/agent-civilization](https://github.com/mohd-km/agent-civilization) |
| **Agent Intent Router** | Classifies requests before they reach an agent | [router.mohammed-km.in](https://router.mohammed-km.in) | [mohd-km/agent-intent-router](https://github.com/mohd-km/agent-intent-router) |
| **Personal Agent Memory Hub** | Daily one-page hub for tasks, 5-type inline approvals, and multi-agent job tracking | [hub.mohammed-km.in](https://hub.mohammed-km.in) | [mohd-km/memory-hub](https://github.com/mohd-km/memory-hub) |
| **Deep Research Report Desk** | Report-first research workspace with inline SVG charts to ingest new ideas into your brain | [desk.mohammed-km.in](https://desk.mohammed-km.in) | [mohd-km/research-desk](https://github.com/mohd-km/research-desk) |
| **Software Build Pipeline** | Staged Idea -> Spec -> Approve -> Build -> Verify cockpit for software projects | [builder.mohammed-km.in](https://builder.mohammed-km.in) | [mohd-km/build-pipeline](https://github.com/mohd-km/build-pipeline) |
| **Personal Network and People Graph** | Human-first personal CRM for circles, warm intro paths, meeting prep, and opportunities | [people.mohammed-km.in](https://people.mohammed-km.in) | [mohd-km/people-network](https://github.com/mohd-km/people-network) |
| **Telegram Agent Control Desk** | Mobile chat front door with allowlist auth, inline Approve/Decline buttons, and briefings | [telegram.mohammed-km.in](https://telegram.mohammed-km.in) | [mohd-km/telegram-agent](https://github.com/mohd-km/telegram-agent) |
| **Call Agent (Voice Agent Bridge)** | Three-lane PSTN phone assistant with owner, guest, and outbound lanes plus unified call + WhatsApp contact memory | [call.mohammed-km.in](https://call.mohammed-km.in) | [mohd-km/voice-agent-bridge](https://github.com/mohd-km/voice-agent-bridge) |
| **Live Voice Assistant** | Direct browser-to-ElevenLabs WebRTC orb with standing token pool prefetch, hardware AEC barge-in, and warm workers | [talk.mohammed-km.in](https://talk.mohammed-km.in) | [mohd-km/live-voice-assistant](https://github.com/mohd-km/live-voice-assistant) |
MIT license.
## Account routing and warm workers

Set `AGENT_RUNTIME_MODULE=./runtime.mjs` for `agent-mesh run` or `npm run worker` to load a trusted local module. The module can export account overrides, adapters for extra accounts, an asynchronous quota reader and read-only sources. Account states are **Active**, **Reserve** and **Off**. A Locked account is treated as Off even for explicit requests. Legacy `lastResort` accounts map to Reserve. Active accounts precede Reserve accounts. Within each state, quota of at least 15% precedes unknown or stale quota, then low quota. An exhausted account with a future reset is skipped. Equal balances prefer the soonest reset. Timestamps use Unix milliseconds and the quota reader receives the account ID and model family on each dispatch.

```js
// runtime.mjs — local example that runs without credentials
export default {
  accountPolicy: { 'cli:gemini': { state: 'Off' } },
  fastAccounts: [{
    id: 'local-example',
    family: 'text',
    state: 'Active',
    run: async prompt => prompt,
    openWorker: async () => ({ run: async prompt => prompt })
  }],
  readSources: { health: { status: 'ok' } }
};
```

For a real account supply `quota(accountId, family)` returning `{ remainingPercent, observedAt, resetAt }` from your provider adapter. A missing, expired or older-than-five-minute snapshot is treated as unknown. Give each warm adapter a unique `id`. Its optional `openWorker()` returns an object with `run(prompt, tier, options)` and optional `close()`. The HTTP worker shares the pool across requests and serializes turns within each warm worker. Cold execution is used if startup fails or a worker reports `WORKER_UNAVAILABLE_BEFORE_DISPATCH`. Short standalone reads such as `show my tasks` and `sync health` use local sources before any provider or quota lookup.

## Connecting with sibling tools

- [Memory Hub](https://github.com/mohd-km/memory-hub) can use this engine as an HTTP worker. Start `npm run worker` with `WORKER_TOKEN`, then configure the hub's `NODES_CONFIG` with a node URL and matching `tokenEnv`. The hub reads `GET /health` and sends `POST /run` with `{ "prompt": "...", "mode": "fast" }`.
- [Agent Intent Router](https://github.com/mohd-km/agent-intent-router) produces the work packet. Run `agent-intent-router --pack --function build --project sample "Review the tests"`. Pass its `objective` as `prompt` and `tier` as `mode` to the worker. Include only authorized packet fields in the prompt.
- [Discord Agent](https://github.com/mohd-km/discord-agent) can run `agent-mesh` through a local executable wrapper. Set `AGENT_RUNNER=cli` and `AGENT_CLI_ENGINE=agent-mesh-discord`. Put `exec agent-mesh run -- "$1"` in an executable shell script named `agent-mesh-discord` on your PATH.
- [Input Engine](https://github.com/mohd-km/input-engine) exposes a `createHttpAdapter({ endpoint })` hook. At the endpoint in your trusted host adapter, map `request.text` to the worker's `prompt`, forward approved `request.context` in the prompt with `hasContext: true`, then emit a `delta` event containing the worker's `result` followed by a `done` event. Keep the bearer token on the server.
