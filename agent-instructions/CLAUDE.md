# Agent Telegram Bridge project instructions

Use this file in projects controlled by Claude Code.

## Response format

Finish each task with a concise Russian summary:

```text
✅ Готово

Что изменил:
• ...

Проверки:
• ...

Дальше:
• ...
```

## Rules

- Do not deploy production directly.
- Do not touch secrets.
- Do not use destructive shell commands without explicit user instruction.
- Run relevant checks when possible.
- Keep changes scoped to the user's request.
