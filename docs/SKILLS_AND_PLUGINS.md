# Skills and plugin notes

This MVP is primarily a self-hosted Telegram bridge. It also ships optional agent instructions:

## Codex skill

Path:

```text
skills/telegram-bridge/SKILL.md
```

Codex skills are directories with `SKILL.md` plus optional scripts/references/assets. Copy this skill into your Codex skills directory or mention it from your workflow if your Codex setup supports custom skills.

## Codex AGENTS.md

Path:

```text
agent-instructions/AGENTS.md
```

Copy it into a controlled repository as `AGENTS.md` so Codex reads project-level instructions before work.

## Claude Code plugin

Path:

```text
claude-plugin/telegram-bridge
```

It contains:

```text
.claude-plugin/plugin.json
skills/telegram-bridge/SKILL.md
```

Claude Code plugins auto-discover skills under `skills/` when the plugin is installed or loaded with `--plugin-dir`.

## Claude CLAUDE.md

Path:

```text
agent-instructions/CLAUDE.md
```

Copy it into a controlled repository as `CLAUDE.md` for project-specific behavior.
