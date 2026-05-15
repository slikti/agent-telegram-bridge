# Roadmap

This roadmap is intentionally practical. The goal is a reliable self-hosted bridge, not a hosted platform.

## Near Term

- Harden Mini App auth with Telegram `initData` verification.
- Add tests for config loading, state persistence, command parsing, and mission orchestration.
- Add a task queue so projects can accept multiple pending tasks.
- Improve server profile security and discourage password storage.
- Add setup screenshots and a short demo GIF.
- Add better doctor checks for project paths, git status, agent auth, and deploy config.

## Next

- GitHub PR creation after successful tasks or missions.
- Per-project and per-user permissions.
- Better Mini App task timeline and logs UI.
- Optional database backend for state.
- Safer remote runner mode for executing tasks on selected SSH hosts.
- Built-in backups for state, logs, patches, and worktrees.

## Later

- Preview deployment adapters for Docker, PM2, Coolify, Dokku, Vercel, and Netlify.
- Webhook mode for Telegram.
- Plugin packages for Codex and Claude Code workflows.
- Audit log export.
- Multi-user team workflows.
