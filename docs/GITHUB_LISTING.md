# GitHub Listing Copy

Use this when filling the repository "About" panel and sharing the project.

## Repository Description

Self-hosted Telegram control panel for Codex CLI and Claude Code: run agent tasks, review diffs/logs/checks, approve deploys, and orchestrate multi-agent missions.

## Website

Use the README until there is a demo site:

```text
https://github.com/<owner>/<repo>#readme
```

## Topics

```text
telegram
telegram-bot
codex
claude-code
ai-agent
coding-agent
self-hosted
developer-tools
automation
typescript
nodejs
devops
```

## Social Preview Text

Run coding agents from Telegram while keeping your bot, server, repos, and agent credentials under your control.

## Short Reddit Pitch

I built a self-hosted Telegram control panel for Codex CLI and Claude Code. It lets me run coding tasks against my own repos, inspect logs/diffs/checks from my phone, approve deploys or rollbacks, and start multi-agent missions with roles like product, designer, QA, frontend, backend, and builder.

The main reason I built it: I wanted the convenience of controlling a coding agent from Telegram without sending my repos through a hosted control plane. The bot, server, project workspace, and agent auth all stay on my side.

It is still MVP-grade, so I am looking for feedback on the architecture, safety model, and what would make this useful for other self-hosted/devops workflows.

## Launch Checklist

- [ ] Verify `.env` is not committed.
- [ ] Verify `data/state.json` is not committed.
- [ ] Verify `config/projects.local.yml` is not committed.
- [ ] Add at least one screenshot or GIF to the README or GitHub release.
- [ ] Run `npm run check`.
- [ ] Run `npm run build`.
- [ ] Create a `v0.1.0` release tag.
