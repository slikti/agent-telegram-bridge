# Agent Telegram Bridge

Self-hosted Telegram control panel for running **Codex CLI** and **Claude Code** against your own projects.

You bring the Telegram bot, the server, and the authenticated coding agent. Agent Telegram Bridge connects them into a phone-friendly workflow: start coding tasks, inspect logs and diffs, run checks, approve deploys, and orchestrate multi-agent missions without handing your repo to a hosted control plane.

> Status: MVP. Useful for personal/self-hosted workflows, but treat it like an admin tool that can modify code and run deploy commands.

## Why This Exists

Coding agents are most useful when they can work inside the same environment where your projects already live. This bridge gives you a small Telegram interface around that environment:

- send a task from Telegram and let Codex/Claude work in a configured repo
- review task logs, git status, diffs, and check output from your phone
- require explicit Telegram approval before deploy or rollback
- run multi-agent missions with separate roles such as product, designer, QA, frontend, backend, content, and builder
- keep the bot, server, source code, and agent credentials under your control

## Features

- Telegram allowlist by numeric `user_id`
- Multiple projects from YAML config
- Project switching with `/use`
- Task execution through `claude --print` or `codex exec`
- Plain text messages can become tasks
- Progress streaming and task logs in `data/logs`
- `/status`, `/diff`, `/logs`, `/tasks`, `/checks`
- Deploy approval flow with inline Telegram buttons
- Rollback approval flow to the git checkpoint before a task
- Multi-agent missions with role prompts and optional git worktrees
- Patch capture and integration for write-capable mission roles
- SSH server onboarding helpers: probe, prepare, install, login
- Built-in Telegram Mini App endpoint
- Docker, systemd, and GitHub Actions CI included

## How It Works

```text
Telegram user
  -> user's Telegram bot
  -> Agent Telegram Bridge on user's server
  -> configured local project workspace
  -> Codex CLI or Claude Code CLI
  -> git diff / checks / deploy command
```

Important: normal `/task` and `/mission` runs happen on the machine where the bridge process is running, inside the configured `project.path`. The SSH commands are onboarding helpers for remote servers; if you want tasks to run on a server, run the bridge on that server or point `project.path` to a mounted/local repo there.

## Quick Start

Requirements:

- Node.js 20+
- a Telegram bot token from `@BotFather`
- your numeric Telegram user ID
- Codex CLI or Claude Code installed and authenticated on the bridge host
- a git repo for each project you want the agent to modify

Install:

```bash
npm install
cp .env.example .env
cp config/projects.yml config/projects.local.yml
```

Edit `.env`:

```env
CONFIG_PATH=./config/projects.local.yml
TELEGRAM_BOT_TOKEN=your_token_from_botfather
ALLOWED_TELEGRAM_IDS=your_numeric_telegram_id
DEFAULT_PROJECT=your_project_key
```

Edit `config/projects.local.yml` and point `path` to a real local repo.

Build and run:

```bash
npm run build
npm run doctor
npm start
```

Open your bot in Telegram:

```text
/start
/whoami
/projects
/use <project>
/task summarize this repository and suggest next improvements
```

## Project Config Example

```yaml
projects:
  my-site:
    name: My Site
    path: /srv/projects/my-site
    agent: codex

    checks:
      - npm install
      - npm run build

    deploy:
      enabled: true
      command: docker compose up -d --build
      url: "https://my-site.example.com"

    preview:
      url: "https://preview-my-site.example.com"

    git:
      autoCommit: false
      branchPrefix: "bot/"

    agents:
      claude:
        command: claude
        args: ["--print", "--output-format", "text"]
      codex:
        command: codex
        args:
          - exec
          - --cd
          - "{workspace}"
          - --sandbox
          - workspace-write
          - --ask-for-approval
          - never
          - --output-last-message
          - "{summaryFile}"
          - --json
          - "-"
```

## Main Telegram Commands

```text
/menu                 open reply-keyboard menu
/miniapp              open Mini App link
/projects             list configured projects
/use <project>        select active project
/task <text>          run a coding task
/mission <goal>       run a multi-agent mission
/roles                show configured mission roles
/missions             list recent missions
/mission_status [id]  show mission status
/mission_logs [id]    show mission report
/patches [id]         show mission patch files
/status               show project git status
/diff                 show git diff and untracked files
/checks               run configured checks
/logs [taskId]        show task logs
/deploy               deploy after inline approval
/rollback [taskId]    rollback after inline approval
/stop                 stop active task
/whoami               show your Telegram user ID
```

Server onboarding helpers:

```text
/servers
/server_add
/server_use <id>
/server_probe
/server_prepare
/server_install <codex|claude>
/server_login <codex|claude>
/server_ssh
```

Full command reference: [docs/COMMANDS.md](docs/COMMANDS.md)

## Multi-Agent Missions

`/mission` starts an orchestrated run:

1. Read-only specialist roles run first, often in parallel.
2. Write-capable roles can run in separate git worktrees when the main repo is clean.
3. Their diffs are saved as patch files under `data/patches`.
4. Patches are applied to the main workspace.
5. A final `builder` role receives the context and polishes the result.

Example:

```text
/mission build a landing page for this product and create a first-user acquisition plan
/mission roles=leader,designer,frontend,qa,builder improve the onboarding flow
```

Role prompts are configurable per project in YAML.

## Mini App

The bridge serves a built-in Mini App at:

```text
http://127.0.0.1:8787/mini-app
```

For Telegram launch buttons, expose it through HTTPS and set:

```env
MINI_APP_PUBLIC_URL=https://bridge.example.com/mini-app
```

Production note: the current Mini App API is MVP-grade. Before exposing it broadly, add Telegram `initData` signature verification and any network controls your deployment needs.

## Deployment Options

- Run directly with `npm start`
- Run as a systemd service: [docs/INSTALL.md](docs/INSTALL.md)
- Build a container with the included `Dockerfile`
- Use `docker-compose.yml` as a starting point

The simplest production setup is usually a dedicated Linux user running the bridge on the same server where the agent CLIs are already authenticated.

## Security Notes

This bridge can modify source code and run deploy commands. Use it carefully.

- keep `.env`, `data/`, and `config/projects.local.yml` out of git
- use `ALLOWED_TELEGRAM_IDS`
- run under a dedicated non-root user
- prefer SSH key auth over password auth
- keep project repos in git
- review `/diff` before `/deploy`
- keep deploy and rollback behind Telegram approval
- prefer Codex `workspace-write` sandbox
- do not use full-access agent modes unless the runner is disposable

More: [docs/SECURITY.md](docs/SECURITY.md)

## Limitations

- one active task per project lane
- persistent state is a local JSON file, not a database
- no built-in queue UI yet
- no built-in PR creation yet
- remote SSH features are setup helpers, not a full remote task runner
- Mini App auth needs hardening before public production use
- password-based SSH profiles are supported but not recommended

## Documentation

- [Installation](docs/INSTALL.md)
- [Command reference](docs/COMMANDS.md)
- [Security checklist](docs/SECURITY.md)
- [Codex CLI notes](docs/CODEX.md)
- [Claude Code notes](docs/CLAUDE_CODE.md)
- [Skills and plugins](docs/SKILLS_AND_PLUGINS.md)
- [Roadmap](ROADMAP.md)
- [Contributing](CONTRIBUTING.md)

## Development

```bash
npm install
npm run check
npm run build
npm run doctor
npm start
```

CI runs `npm ci`, `npm run check`, and `npm run build`.

## License

MIT. See [LICENSE](LICENSE).
