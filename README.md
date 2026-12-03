# Multi-Node Agent Engine

> **Open-source edition:** This is a standalone open-source version adapted from the private system I run daily. My personal setup is more complex and wired into private accounts and custom automations, so I stripped out the private layers and packaged the core functionality here so anyone can run it on their own machine.

I use a unified personal AI system every day to run tasks across my own machines and coding agents. This engine is one part of that system. I decided to open-source it as a standalone tool so you can use the routing and scheduling without adopting the rest of my setup.

It works entirely on your own PC with your existing coding agents: Claude Code, Codex, Gemini CLI, or Antigravity (`agy`). No cloud server is required. Your chosen agent may still connect to its own provider as usual.

## Quickstart

Requires Node.js 22 or newer and at least one installed and authenticated coding CLI. There are no package dependencies.

```bash
git clone https://github.com/mohd-km/agent-engine.git
cd agent-engine
npm run setup
node src/cli.js run "Explain this project"
node src/cli.js run --mode think "Review the architecture"
```

The setup wizard detects available CLIs, asks for a workspace, and saves `.env` and `nodes.json`. It asks before replacing existing configuration. A human or a coding agent can run these commands. To inspect available CLIs without changing files, run `node src/setup.js --non-interactive --check`.

The engine prefers the configured CLI. `CLI_CMD` is a single executable name or path; a custom CLI receives the prompt on standard input. The standard CLI adapters use each tool's non-interactive prompt mode. Tasks run in `WORKSPACE`, with a timeout and captured output. If no CLI is installed, an optional configured API provider can handle text-only tasks in `--mode fast`. API requests may incur provider charges.

## Optional cloud worker

Run this on a cloud VPS or another machine with Node.js and a coding CLI installed. Configure its `.env` with a strong `WORKER_TOKEN`, `WORKSPACE`, and optionally `WORKER_CONCURRENCY` and `WORKER_PORT`. Run:

```bash
npm run worker
```

The worker listens on loopback by default. For access over Tailscale, set `WORKER_HOST` to the machine's Tailscale address, or place the worker behind an HTTPS reverse proxy. Do not expose plain HTTP on the public internet. The worker token grants the ability to run coding tasks in its configured workspace, so share it only with trusted clients.

On your PC, run `npm run setup` and enter the worker URL and token, or edit `nodes.json` and `.env` using `nodes.example.json` as a guide. The scheduler checks each node's live free RAM and available slots before dispatching. It tries nodes in their configured order, so put your local node first for cloud overflow when local capacity is unavailable. CLI jobs require 512 MB of free RAM by default; set `MIN_FREE_RAM_MB` to change this. Jobs submitted through the library can specify `ramBytes` and capability `tags`. Local concurrency counts are shared within one engine process, while worker slots are enforced across requests by the worker.

The worker exposes `GET /health` and authenticated `POST /run`. Its workspace is set on the worker, not by remote requests. A worker handles up to its configured concurrency limit. Set `NODES_CONFIG` to use a different node file.

## Other building blocks

The library includes complexity routing, provider failover with cooldowns, parallel fan-out, a local job queue, file claims, and expired-lease recovery. See `src/index.js` and the tests for the programmatic API. `npm run demo` runs a local simulation.

## Testing

```bash
node --test
```

MIT license.

## Interactive prototype & visual flow

Try the live browser prototype (zero setup, runs in your browser): [engine.mohammed-km.in](https://engine.mohammed-km.in)

## Preview

![Desktop preview](docs/screenshot-desktop.png)

```mermaid
flowchart LR
  A[Your PC: npm run setup] --> B[Local Coding CLIs: Claude / Codex / Gemini / AGY]
  B --> C{Complexity & RAM Router}
  C -->|Quick or Local| D[Run on Local PC]
  C -->|Heavy or Busy| E[Overflow to Cloud Node: npm run worker]
  D --> F[Results & Audit Trail]
  E --> F
```

## How it connects to the Digital Brain

In my own setup, this engine sits underneath my [Digital Brain Architecture](https://brain.mohammed-km.in), routing work across multiple coding agents and compute nodes so heavy tasks never stall one machine. You can run it standalone on your PC today, or pair it with a Digital Brain Markdown folder when you manage many parallel tasks across devices.

## Part of the Digital Brain Architecture

Start with the full system map: **[Digital Brain Architecture (brain.mohammed-km.in)](https://brain.mohammed-km.in)**

Think of the Digital Brain as the **DNA of your information**: a portable Markdown folder of memory, rules, and project state that can be cloned across multiple machines (a dual-computing setup with your local PC and an optional cloud server) and orchestrated by your coding agents (Claude Code, Codex, Gemini, Antigravity).

From a software standpoint, each repository below is intentionally shipped as an **independent, standalone tool** so you can install just one piece on your PC in two minutes with zero cloud required. Their value multiplies when you connect them around a shared Digital Brain folder and optional cloud node:

| Component | What it does in the system | Interactive Prototype | Open-Source Repo |
|---|---|---|---|
| **Digital Brain Architecture** | Core portable Markdown memory, routing, and dual-platform architecture | [brain.mohammed-km.in](https://brain.mohammed-km.in) | System architecture |
| **Multi-Node Agent Engine** **(this repo)** | Routes work across local CLIs, API failover, and PC + cloud compute nodes | [engine.mohammed-km.in](https://engine.mohammed-km.in) | [mohd-km/agent-engine](https://github.com/mohd-km/agent-engine) |
| **Personal Agent Memory Hub** | Daily one-page hub for tasks, 5-type inline approvals, and multi-agent job tracking | [hub.mohammed-km.in](https://hub.mohammed-km.in) | [mohd-km/memory-hub](https://github.com/mohd-km/memory-hub) |
| **Deep Research Report Desk** | Report-first research workspace with inline SVG charts to ingest new ideas into your brain | [desk.mohammed-km.in](https://desk.mohammed-km.in) | [mohd-km/research-desk](https://github.com/mohd-km/research-desk) |
| **Software Build Pipeline** | Staged Idea -> Spec -> Approve -> Build -> Verify cockpit for software projects | [builds.mohammed-km.in](https://builds.mohammed-km.in) | [mohd-km/build-pipeline](https://github.com/mohd-km/build-pipeline) |
| **Personal Network and People Graph** | Human-first personal CRM for circles, warm intro paths, meeting prep, and opportunities | [people.mohammed-km.in](https://people.mohammed-km.in) | [mohd-km/people-network](https://github.com/mohd-km/people-network) |
| **Telegram Agent Control Desk** | Mobile chat front door with allowlist auth, inline Approve/Decline buttons, and briefings | [telegram.mohammed-km.in](https://telegram.mohammed-km.in) | [mohd-km/telegram-agent](https://github.com/mohd-km/telegram-agent) |
| **AI Voice Desk Bridge** | Real-time phone front door with strict Owner vs. Guest lanes and mid-call tool calling | [voice.mohammed-km.in](https://voice.mohammed-km.in) | [mohd-km/voice-agent-bridge](https://github.com/mohd-km/voice-agent-bridge) |
