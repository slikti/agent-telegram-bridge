# Security checklist

This bridge can modify code and run deploy commands on your server. Treat it like a production admin tool.

## Required

- Use `ALLOWED_TELEGRAM_IDS`.
- Run under a dedicated Linux user, not root.
- Keep project repos in git.
- Review `/diff` before `/deploy`.
- Keep deploy behind the inline approval button.
- Use SSH keys with limited repo access.
- Keep `.env` outside git.

## Recommended

- Run projects in containers.
- Give the bridge user only the permissions it needs.
- For Codex, prefer `--sandbox workspace-write`.
- Avoid `--dangerously-bypass-approvals-and-sandbox` except inside a disposable isolated runner.
- Use server firewall rules.
- Add monitoring and backups.

## Dangerous commands

Do not put these into deploy commands unless you are certain:

```bash
rm -rf /
git reset --hard origin/main
DROP DATABASE
terraform destroy
docker system prune -a --volumes
```

Rollback uses `git reset --hard <checkpoint>` and therefore requires explicit Telegram approval.
