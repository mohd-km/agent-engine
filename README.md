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

## How Auto routes a request

Short lookups and simple transformations use `fast`. Analysis, work with dependent steps and longer requests go to `think`. A follow-up like “Take another look” can go to `think` when you give it notes about a payment migration. Pass those notes with `--context`, which you can repeat for several excerpts.

```bash
node src/cli.js plan --context "Compare risks in the payment migration" "Take another look"
node src/cli.js plan --mode think --engine claude "Mode: fast. Engine: Codex. Count the files."
node src/cli.js run --node pc "Use Claude Code. Review these changes."
```

Instructions in the task text take priority over flags. `Mode: auto` resets a mode flag, and `Engine: auto` and `Node: auto` do the same for engine and placement. Code blocks, quoted directives and context excerpts cannot override the route. The classifier runs locally with fixed rules and returns a reason. The `plan` command prints that reason without contacting a worker or starting an agent.

Auto tries cloud workers first for portable tasks, then uses a local node if none have capacity. Work that requires your PC browser, local desktop or home IP stays on the PC. Use `--node pc`, `--node cloud` or a configured node ID to pin a task. A cloud override conflicts with an explicit PC requirement and stops the task.

Name Claude Code, Codex, Gemini or Antigravity to select its executable on the chosen machine. With `--engine auto`, the worker tries the configured `CLI_CMD` first, then the supported tools in their default order. Set `CLI_CMD` to a single executable name or path. Custom tools receive the prompt on standard input. The tier classifies the request and gates the optional text API fallback. Coding tools keep their own model and reasoning settings. If no coding tool is installed, an API configured on the worker can handle `fast` tasks in Auto. Provider charges may apply.

For use from JavaScript, import `classifyIntent` or `classifyTier` from `agent-engine`. You can pass one string or an array of excerpts as `context` to `classifyIntent`. It returns the tier, engine, preferred node and reasons. Capacity checks happen when a job is scheduled.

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
  D -->|No eligible machine has room| H["Report capacity error"]
  E --> G["Return task result"]
  F --> G
```

## Ecosystem

Agent Engine grew out of the [Digital Brain project](https://brain.mohammed-km.in), which keeps memory, rules and project state in a portable Markdown folder. You can install the engine on its own.

| Component | What it does in the system | Interactive Prototype | Open-Source Repo |
|---|---|---|---|
| **Digital Brain Architecture** | Core portable Markdown memory, routing, and dual-platform architecture | [brain.mohammed-km.in](https://brain.mohammed-km.in) | System architecture |
| **Multi-Node Agent Engine** **(this repo)** | Routes work across local CLIs, API failover, and PC + cloud compute nodes | [engine.mohammed-km.in](https://engine.mohammed-km.in) | [mohd-km/agent-engine](https://github.com/mohd-km/agent-engine) |
| **Agent Intent Router** | Classifies requests before they reach an agent | [router.mohammed-km.in](https://router.mohammed-km.in) | [mohd-km/agent-intent-router](https://github.com/mohd-km/agent-intent-router) |
| **Personal Agent Memory Hub** | Daily one-page hub for tasks, 5-type inline approvals, and multi-agent job tracking | [hub.mohammed-km.in](https://hub.mohammed-km.in) | [mohd-km/memory-hub](https://github.com/mohd-km/memory-hub) |
| **Deep Research Report Desk** | Report-first research workspace with inline SVG charts to ingest new ideas into your brain | [desk.mohammed-km.in](https://desk.mohammed-km.in) | [mohd-km/research-desk](https://github.com/mohd-km/research-desk) |
| **Software Build Pipeline** | Staged Idea -> Spec -> Approve -> Build -> Verify cockpit for software projects | [builds.mohammed-km.in](https://builds.mohammed-km.in) | [mohd-km/build-pipeline](https://github.com/mohd-km/build-pipeline) |
| **Personal Network and People Graph** | Human-first personal CRM for circles, warm intro paths, meeting prep, and opportunities | [people.mohammed-km.in](https://people.mohammed-km.in) | [mohd-km/people-network](https://github.com/mohd-km/people-network) |
| **Telegram Agent Control Desk** | Mobile chat front door with allowlist auth, inline Approve/Decline buttons, and briefings | [telegram.mohammed-km.in](https://telegram.mohammed-km.in) | [mohd-km/telegram-agent](https://github.com/mohd-km/telegram-agent) |
| **AI Voice Desk Bridge** | Real-time phone front door with strict Owner vs. Guest lanes and mid-call tool calling | [voice.mohammed-km.in](https://voice.mohammed-km.in) | [mohd-km/voice-agent-bridge](https://github.com/mohd-km/voice-agent-bridge) |
\nMIT license.\n