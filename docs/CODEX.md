# Codex CLI notes

## Install

```bash
npm i -g @openai/codex
codex
```

Sign in when the CLI prompts you.

## Test manually

```bash
cd /srv/projects/your-project
codex exec --cd "$PWD" --sandbox workspace-write --ask-for-approval never "Summarize this project"
```

## Bridge default

The bridge passes the prompt through stdin:

```bash
codex exec \
  --cd "{workspace}" \
  --sandbox workspace-write \
  --ask-for-approval never \
  --output-last-message "{summaryFile}" \
  --json \
  -
```

## Safety

Use `workspace-write` for normal work. Avoid bypassing approvals and sandboxing unless the agent runs inside a disposable isolated VM/container.
