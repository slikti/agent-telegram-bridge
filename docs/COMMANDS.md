# Telegram command reference

## `/projects`

Shows configured projects from `projects.yml`.

## `/use <project>`

Selects the active project for your Telegram user.

## `/task <text>`

Starts one agent task in the selected project.

Example:

```text
/task добавь форму заявки и проверь npm run build
```

## `/mission <goal>`

Starts a multi-agent mission in the selected project. Specialist roles run in
parallel as read-only agents, then the `builder` role receives their summaries
and can modify the project.

When `mission.useWorktrees=true` and the selected project is a clean git
repository, write-capable roles run in separate `git worktree` directories.
Their diffs are saved as patches in `data/patches`, applied to the main
workspace, and then the final `builder` role polishes the integrated result.

Examples:

```text
/mission сделать лендинг продукта и план привлечения первых лидов
/mission roles=leader,designer,marketer,builder обновить сайт под новый оффер
```

## `/roles`

Shows the role catalog for the selected project, including default roles and
which roles can modify files.

## `/missions`

Lists recent missions.

## `/mission_status [missionId]`

Shows a compact mission card with status, selected project, roles, task count,
start time, finish time, and error if any.

## `/mission_tasks [missionId]`

Lists task IDs created by each role in the mission. Also shows patch file paths
for write-capable role tasks when available.

## `/mission_logs [missionId]`

Shows the mission report. Without `missionId`, shows the latest mission in the
selected project.

## `/patches [missionId]`

Lists patch files produced by write-capable mission roles.

## `/mission_stop [missionId]`

Stops running role tasks for the selected mission and marks the mission as
cancelled. Without `missionId`, stops the latest mission in the selected
project.

## `/quickstart`

Shows the recommended user workflow from project selection to mission, review,
checks, and deploy.

## `/commands`

Shows all commands grouped by area.

## Plain text task

If `TEXT_MESSAGES_CREATE_TASKS=true`, any normal text message becomes a task.

## `/status`

Shows project path, agent, branch, HEAD and `git status --short`.

## `/diff`

Sends `git diff --stat`, untracked files and full `git diff`.
If it is too long, it is sent as a text file.

## `/logs [taskId]`

Shows last logs. Without taskId, shows logs for the latest task in selected project.

## `/checks`

Runs commands from `checks` in `projects.yml`.

## `/deploy`

Shows deploy command and asks for inline approval.

## `/rollback [taskId]`

Rolls back to the git commit that existed before the selected task started. Requires inline approval.

## `/stop`

Stops the active task in the selected project.

## `/whoami`

Shows your Telegram numeric user ID.
