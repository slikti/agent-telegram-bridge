# Claude Code notes

## Install

Recommended:

```bash
curl -fsSL https://claude.ai/install.sh | bash
claude
/login
```

Alternative:

```bash
npm install -g @anthropic-ai/claude-code
claude
/login
```

## Test manually

```bash
cd /srv/projects/your-project
claude --print "Summarize this project"
```

## Bridge default

```bash
claude --print --output-format text
```

The bridge sends the task prompt through stdin. If your Claude Code version requires the prompt as an argument instead of stdin, change project config to a wrapper script, for example:

```yaml
agents:
  claude:
    command: ./scripts/claude-stdin-wrapper.sh
    args: []
```

Wrapper:

```bash
#!/usr/bin/env bash
set -euo pipefail
prompt="$(cat)"
claude --print --output-format text "$prompt"
```

## Optional permission mode

After you test locally, you can configure permission flags in `projects.yml`, for example:

```yaml
args: ["--print", "--permission-mode", "acceptEdits", "--output-format", "text"]
```

Use conservative permissions for production projects.
