# Contributing

Thanks for taking a look at Agent Telegram Bridge.

This project is an MVP, so the most useful contributions are practical fixes, security hardening, documentation improvements, and small features that keep the bridge easy to self-host.

## Development Setup

```bash
npm install
npm run check
npm run build
```

For local runtime testing:

```bash
cp .env.example .env
cp config/projects.yml config/projects.local.yml
npm run doctor
npm start
```

Do not commit `.env`, `data/`, `node_modules/`, `dist/`, or `config/projects.local.yml`.

## Pull Request Guidelines

- Keep changes focused and explain the user-facing behavior.
- Add or update docs when commands, config, or deployment behavior changes.
- Run `npm run check` and `npm run build` before opening a PR.
- Avoid introducing hosted services as required dependencies. The default path should remain self-hosted.
- Treat deploy, rollback, SSH auth, and Mini App auth changes as security-sensitive.

## Good First Issues

- Improve setup docs for common VPS providers.
- Add screenshots or GIFs to the README.
- Add safer SSH key onboarding examples.
- Add tests around config loading, state persistence, and command parsing.
- Improve Mini App authentication with Telegram `initData` verification.
- Add a task queue view and clearer task lifecycle states.

## Security

Please do not open public issues for secrets, auth bypasses, command injection paths, or other sensitive vulnerabilities. See [SECURITY.md](SECURITY.md).
