---
name: telegram-bridge-report
description: Use when a coding task is being run from Agent Telegram Bridge and the final response must be concise, user-facing, deploy-safe, and suitable for Telegram.
---

# Telegram Bridge Report Skill

When this skill is active, finish the task with a concise Russian report that is easy to send in Telegram.

## Final report format

```text
✅ Готово

Что изменил:
• ...

Файлы:
• ...

Проверки:
• ...

Дальше:
• ...
```

## Rules

- Do not deploy production directly.
- Do not edit secrets, `.env`, keys, or tokens.
- Keep the summary short and understandable for a non-terminal user.
- Mention preview/deploy URLs only if the project exposes them or the task produced them.
- If checks failed, clearly say what failed and what should be fixed next.
