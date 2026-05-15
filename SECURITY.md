# Security Policy

Agent Telegram Bridge can run coding agents, modify repositories, and execute deploy commands. Treat it like an admin tool.

## Reporting Vulnerabilities

If you find a vulnerability, please do not publish a working exploit in a public issue.

Until this project has a dedicated security contact, open a GitHub issue with a high-level description and mark that you can share details privately, or contact the maintainer through the profile listed on the repository.

Useful details:

- affected version or commit
- deployment mode
- whether the bridge was exposed publicly
- expected impact
- minimal reproduction steps, without secrets

## Supported Versions

This is an MVP. Security fixes target the latest `main` branch unless releases are introduced later.

## Deployment Checklist

- Use a dedicated non-root Linux user.
- Keep `.env`, `data/`, and `config/projects.local.yml` out of git.
- Keep `ALLOWED_TELEGRAM_IDS` strict.
- Prefer SSH keys over password auth.
- Use git-backed project workspaces.
- Review `/diff` before `/deploy`.
- Keep `/deploy` and `/rollback` behind inline approval.
- Expose the Mini App only behind HTTPS and harden auth before production use.
- Prefer sandboxed agent modes such as Codex `workspace-write`.

More operational notes are in [docs/SECURITY.md](docs/SECURITY.md).
