# Nimbus

Nimbus is a self-hosted team of AI agents that runs on your Windows PC. You talk to an **Orchestrator** in a chat app; it hands work to specialist agents (builder, reviewer, researcher, QA, writer and others), collects their results and reports back. Each agent has its own instructions, memory, task history, files and browser.

The agents run on the subscriptions you already have — **ChatGPT** (through the Codex CLI) and **Claude** (through Claude Code) — with an optional **local model** served by Unsloth Studio. Nimbus never spends money beyond those subscriptions unless you turn that on.

You can use it from a browser, from your phone as an installable web app, or from the native **Nimbus Desktop** app for Windows.

## Contents

- [What you get](#what-you-get)
- [Requirements](#requirements)
- [Install and start](#install-and-start)
- [Sign in](#sign-in)
- [Using Nimbus](#using-nimbus)
- [Models, fallback and paid usage](#models-fallback-and-paid-usage)
- [Desktop app](#desktop-app)
- [Phone and remote access](#phone-and-remote-access)
- [Configuration](#configuration)
- [Command line and API](#command-line-and-api)
- [Backups and moving to another PC](#backups-and-moving-to-another-pc)
- [Development](#development)
- [Documentation](#documentation)
- [Credits](#credits)

## What you get

- **An agent team.** One Orchestrator and twenty specialist roles, including a GitHub lead with five sub-agents. You can add, edit, nest and regroup agents. See [workers](docs/WORKERS.md).
- **Projects.** A project is one place for a piece of work: its threads, its own team, its folder and its notes. The team starts with an Orchestrator, a Builder, a QA Engineer and an Automation Engineer, and the Orchestrator can add more specialised agents.
- **Chats and group chats.** Talk to any agent directly, or post a goal to a group chat where the lead splits the work and agents @mention each other.
- **Model waterfall per agent.** Each agent tries its best-suited model first and moves to the next source when one fails, with the real reason shown for every skip.
- **No surprise charges.** Paid overage on either subscription is off by default, globally and per agent.
- **Tools.** Files, terminals, patches, an isolated browser per agent, image viewing, design rendering, research, Git and engineering checks, plus any MCP connectors you add. See the [tool directory](docs/TOOLS.md).
- **Approvals.** Agents ask before sending, paying, deleting or merging, according to rules you set.
- **Self-maintenance.** Agents can update Nimbus's own code through a snapshot → validate → supervised-restart workflow. See [capabilities](docs/CAPABILITIES.md).
- **Secure sign-in.** Username, password and a passkey, or a passkey on its own (Windows Hello, iCloud Keychain, Google Password Manager or a security key).
- **Encrypted backups** you can restore on another PC.

## Requirements

- Windows 10 or 11.
- [Node.js](https://nodejs.org/) 22.13 or newer, with npm. Nimbus is developed and tested on Node 26.
- At least one model source:
  - **ChatGPT:** the [Codex CLI](https://github.com/openai/codex), signed in with `codex login` as the Windows account that runs Nimbus. Nimbus checks that it is a subscription login and never switches to API-key billing.
  - **Claude:** [Claude Code](https://docs.claude.com/en/docs/claude-code), connected in **Settings → Claude subscription** with a token from `claude setup-token`, or the PC's existing `claude` login.
  - **Local (optional):** [Unsloth Studio](https://unsloth.ai/) with a model that supports tool calls, and an NVIDIA GPU. Nimbus starts Unsloth's API server and loads the model itself.
- For the desktop app: the .NET SDK to build it and the WebView2 runtime (included with Windows 11).

## Install and start

```powershell
git clone <this repository> Nimbus
cd Nimbus
.\Setup-Nimbus.ps1
.\Start-Nimbus.ps1
```

`Setup-Nimbus.ps1` checks the Node.js version, restricts file access to your Windows account, installs dependencies and the Playwright browser, writes the initial configuration and runs `npm run doctor`. `Start-Nimbus.ps1` starts Nimbus under a hidden supervisor that restarts it if it stops.

Then open <http://127.0.0.1:8787>.

| Task | Command |
| --- | --- |
| Stop (waits for running tasks to reach a safe point) | `.\Stop-Nimbus.ps1` |
| Start automatically when you sign in to Windows | `.\Install-NimbusStartup.ps1`, or install the desktop app with `-StartAtSignIn` |
| Check the installation | `npm run doctor` |

Logs are in `data/server.stdout.log` and `data/server.stderr.log`. Everything Nimbus stores (database, agent files, credentials, backups) is under `data/`, which Git ignores.

## Sign in

The owner signs in with **username + password + passkey**. Enrol the first passkey by following [passkey setup](docs/PASSKEYS.md); passkeys only work at the HTTPS address you configure as `NIMBUS_PUBLIC_ORIGIN`.

Once a passkey is registered, the sign-in page also shows **Sign in with passkey**, which needs no username or password. It's on by default and can be turned off in settings. A synced passkey is only as safe as the account that syncs it, so protect that account.

On the Nimbus PC itself you can show the generated dashboard password with:

```powershell
node bin/ui-password.mjs
```

## Using Nimbus

- **Start on Home.** It shows what needs you (questions and approvals), what is running, the last 24 hours and the next routines, and has a box to hand out a task.
- **Ctrl+K** jumps to an agent, a chat, a setting or an action. From two letters on it also searches the messages.
- **Settings** (the gear at the bottom left, or the bar on a phone) holds everything in one window, with a search box.
- **Talk to the Orchestrator** for anything that needs several agents. It assigns the work and collects verified results.
- **Talk to an agent directly** for a focused job. Messages default to **Add context**, which feeds into the agent's running task. **New task** starts a separate one.
- **Threads** keep topics apart. The pencil in a chat, or `/new`, starts another chat with the same agent. It remembers its facts (memory) everywhere, but not what was said in the other threads. The button with the thread's name switches, renames, archives and deletes.
- **Files** in the sidebar lists the documents, pictures and films of all agents and projects, and what you sent. It knows what agents wrote with their file tools and which files they named in their answers. Open a file there, go to the chat it came from, or put an earlier version back (kept for 30 days).
- **Undo file changes.** The card of a finished task says how many files it changed. Open it to see every change line by line, undo single files or all of them, and bring a change back. Changes an agent made with a command in a terminal are not covered.
- **Pictures.** Ask any agent for a picture, or attach one and say what should change. ChatGPT paints it on your plan (never on paid credit) and it is attached to the answer. Click a picture to see it large, mark places with boxes, arrows or numbers, and send that back. Settings → ChatGPT has the switch.
- **Watchdog.** Nimbus looks after what it depends on (internet, iMessage and its certificate, the model server, backups, disk space, sign-ins) and after services you add. Home says when one stops working, and the Orchestrator's chat keeps the history. No model is used for this. Settings → Watchdog shows everything.
- **Create a project** with **New → New project**. A name is enough: Nimbus makes the team and a folder. A click on the project opens its page, where you start threads and see what is going on, the notes and the files. Tasks of the project work in its folder. Every new thread knows the notes, but not what was said in the other threads.
- **Approvals** appear in the chat and the bell menu. Agents can also ask you questions mid-task.
- **Chat commands** in an agent's chat include `/model`, `/effort`, `/providers`, `/usage`, `/context`, `/compact`, `/stop` and `/rename`.
- **Agent settings** (click the agent's name) hold its instructions, tools, model order, paid-usage switch, approval rules and connectors.

The sidebar can be rearranged by dragging agents and groups; see [sidebar organisation](docs/WORKERS.md#sidebar-organization).

## Models, fallback and paid usage

Each agent has an ordered list of model sources, its **waterfall**. By default the order comes from the agent's role. Coding roles start with Claude Opus or GPT Sol, research starts with GPT Astra, and so on (the full table is in [Claude subscription](docs/CLAUDE-SUBSCRIPTION.md#how-a-worker-picks-a-model)). The local Unsloth model always comes last. You can replace the order for any agent in its settings.

A task starts at the first available source. If that source fails (an outage, a usage limit, a context limit or a missing model), Nimbus moves to the next one and posts the actual reason in the chat. Sources you've switched off in settings, or that your plan doesn't include, are skipped silently.

**Paid usage is off by default.** Nimbus will not use Claude extra usage or purchased ChatGPT credits unless you allow it, either for everyone (**Settings → Paid usage**) or for a single agent (**Allow paid usage for this agent** in its settings). Only the signed-in owner can change these switches. Agents and local admin scripts can't.

Long tasks keep their full history on disk. What's sent to the model is trimmed automatically when it gets too long: older completed tool results are summarised, and your own messages are always kept word for word. You can also run `/compact`. See [context](docs/CONTEXT.md).

## Desktop app

**Nimbus Desktop** is a native Windows app (WinUI 3) that shows the Nimbus interface in WebView2. It adds:
- a tray icon (closing the window keeps Nimbus running);
- Windows notifications;
- Windows Hello for passkeys;
- an optional start at sign-in.

It uses the same server and leaves remote access unchanged.

```powershell
desktop\build.ps1
desktop\install.ps1 -StartAtSignIn
```

It installs per user, without administrator rights. The build is unsigned, so SmartScreen may warn the first time. See [desktop/README.md](desktop/README.md).

## Phone and remote access

Nimbus listens only on this PC by default. To reach it from your phone or another computer, put it behind an HTTPS tunnel or reverse proxy (for example a Cloudflare Tunnel) and set `NIMBUS_PUBLIC_ORIGIN` in `.env` to that address. On iPhone or Android, open the address and add it to your home screen. See [remote access](docs/REMOTE-ACCESS.md) and [iOS web app](docs/IOS-PWA.md).

Never expose Nimbus to a network before sign-in and a passkey are set up. Read [security](docs/SECURITY.md) first.

## Configuration

Settings you change often are in the app: **Settings** for models, local models, permissions and billing, and each agent's **Settings**. The full configuration is in `nimbus.config.json` (copied from `nimbus.config.example.json`). Key sections:

| Section | What it controls |
| --- | --- |
| `cloud` | ChatGPT/Codex: on/off, model mapping (`auto` picks the newest model your account offers), concurrency. |
| `claude` | Claude subscription: on/off and model mapping. |
| `local` | Unsloth: on/off, address, model, idle unload, and the API key (stored encrypted with Windows DPAPI; enter it in **Settings → Local models**). |
| `routing` | Role rankings (`providerRanking`) and fallback tiers. |
| `billing` | `allowPaidUsage` (default `false`), also in **Settings → Paid usage**. |
| `workers` | Concurrency, step limits, timeouts, and `permissionMode` (`rules` or `all`). |
| `context` | Automatic history trimming and its size limits. |
| `browser` | Headless mode and tab limits for agent browsers. |
| `mcpServers` | MCP connectors (also manageable in the Marketplace). |

`.env` holds environment settings such as `NIMBUS_PUBLIC_ORIGIN`, `NIMBUS_USERNAME`, `HOST` and `PORT` (default `127.0.0.1:8787`). Secrets are never stored in Git.

## Command line and API

Local scripts authenticate with `data/admin.token`, which is accepted only from this PC and is never shown to models.

```powershell
node --env-file-if-exists=.env bin/nimbus.mjs GET /api/tasks
node --env-file-if-exists=.env bin/nimbus.mjs POST /api/tasks '{"worker":"Builder","task":"Create and verify a small artifact","requestId":"example-1"}'
node --env-file-if-exists=.env bin/nimbus.mjs GET /api/runs/1/events
```

`POST /api/tasks` accepts a worker name or ID, the task, context, file paths and a `requestId` that makes retries safe. Leave out the worker to send the task to the Orchestrator. Other useful scripts are in `bin/`:
- `doctor.mjs` checks the installation;
- `team-status.mjs` shows what every agent is doing;
- `backup.mjs` makes backups;
- `skills.mjs` inspects and imports skills;
- `verify-*.mjs` runs live checks.

## Backups and moving to another PC

```powershell
node --env-file-if-exists=.env bin/backup.mjs
```

This saves everything needed to run Nimbus on another PC: the whole Nimbus folder, the Lumos folder, the programs and sign-ins they use, and the Windows tasks, services, firewall rules and search path. [restic](https://restic.net) stores it encrypted in the backup folder chosen in **Settings → Backups**, for example a network share, and saves only what changed. Put `restic.exe` in `data/tools/restic/`.

Nimbus does this every night at 03:15 and catches up after a missed night. It checks every backup, tries a restore, and keeps good backups for 14 days, 8 weeks and 12 months (`backup.keep` in `nimbus.config.json`). A backup counts as good only when nothing is missing; otherwise the result names what is missing.

Keep the recovery key in a private place, away from this PC and the backup folder. Nothing can be restored without it:

```powershell
node --env-file-if-exists=.env bin/backup.mjs --export-key D:\Private\nimbus-recovery-key.txt
```

- **On this PC:** choose a backup in **Settings → Backups** and select **Restore**. Nimbus saves its current state, goes back to the backup and restarts. This covers the Nimbus folder.
- **On a new PC:** open the `restore` folder inside the backup folder and run `Restore-Nimbus.cmd`. It needs the recovery key and administrator rights, and installs nothing else first.

`bin/backup.mjs` also has `--list`, `--check` (reads every stored part back), `--delete` and `--restore`. Old `.nbak` files open with `--restore-old <file> <empty folder> <key file>`.

## Development

```powershell
npm ci
npm test
```

Tests run against temporary data and never touch your real `data/` folder. Use `npm test` (or `node --test` with the `tests/*.test.mjs` glob); a bare `node --test` also picks up stray files and can hang. The browser tests need Playwright's Chromium and WebKit (`npx playwright install chromium webkit`).

`npm run verify:live` runs real tasks against a running server and writes a receipt to `data/verification/`. It uses normal subscription capacity. See [verification](docs/VERIFICATION.md).

Layout:

| Path | Contents |
| --- | --- |
| `server.js` | HTTP server, sign-in, API routes |
| `runner.js` | Runs agent tasks: model turns, tools, checkpoints, fallback |
| `runtime/` | Providers, tools, projects, skills, configuration, security |
| `public/` | The web app (plain JavaScript, no build step) |
| `desktop/` | Nimbus Desktop (C#, WinUI 3) |
| `bin/` | Command-line tools |
| `scripts/` | Supervisor and maintenance scripts |
| `tests/` | Automated tests |
| `docs/` | Detailed documentation |

Changes go in on feature branches through pull requests, one area per pull request.

## Documentation

| Topic | Document |
| --- | --- |
| Agents, roles, hierarchy, tool budgets | [WORKERS.md](docs/WORKERS.md) |
| Tool directory | [TOOLS.md](docs/TOOLS.md) |
| What's implemented and what isn't | [CAPABILITIES.md](docs/CAPABILITIES.md) |
| Claude subscription and model ranking | [CLAUDE-SUBSCRIPTION.md](docs/CLAUDE-SUBSCRIPTION.md) |
| Building missing tools | [TOOL-DEVELOPMENT.md](docs/TOOL-DEVELOPMENT.md) |
| Context trimming and `/compact` | [CONTEXT.md](docs/CONTEXT.md) |
| MCP connector scopes | [MCP-SCOPE.md](docs/MCP-SCOPE.md) |
| Passkeys and recovery | [PASSKEYS.md](docs/PASSKEYS.md) |
| Security model | [SECURITY.md](docs/SECURITY.md) |
| Remote access | [REMOTE-ACCESS.md](docs/REMOTE-ACCESS.md) |
| iPhone web app | [IOS-PWA.md](docs/IOS-PWA.md) |
| Test and live-verification records | [VERIFICATION.md](docs/VERIFICATION.md) |
| Desktop app | [desktop/README.md](desktop/README.md) |

## Credits

Nimbus for Windows is a fork of [Brandon-Rios/nimbus](https://github.com/Brandon-Rios/nimbus). The original Git history is preserved. The look, the themes, the code colours, Home, Ctrl+K, the Settings window and the usage strip follow its version 2.11.1, used under the [MIT licence](public/vendor/nimbus-upstream-LICENSE.txt).
