import fs from "node:fs";
import path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import type { AppConfig, EnvConfig, ProjectConfig, TaskRecord } from "./types.js";
import { StateStore } from "./state.js";
import { appendLog, runShell, shellQuote } from "./shell.js";
import { buildAgentPrompt, readTail } from "./format.js";

export interface StartTaskInput {
  projectKey: string;
  missionId?: string;
  role?: string;
  rolePrompt?: string;
  canModify?: boolean;
  lane?: string;
  workspacePath?: string;
  userId: number;
  username?: string;
  prompt: string;
  onProgress?: (task: TaskRecord, chunk: string) => Promise<void>;
  onFinish?: (task: TaskRecord) => Promise<void>;
}

export class TaskManager {
  private readonly activeByLane = new Map<string, { taskId: string; process: ChildProcessWithoutNullStreams }>();

  constructor(
    private readonly env: EnvConfig,
    private readonly appConfig: AppConfig,
    private readonly state: StateStore
  ) {
    fs.mkdirSync(this.env.dataDir, { recursive: true });
    fs.mkdirSync(this.logsDir, { recursive: true });
  }

  get logsDir(): string {
    return path.join(this.env.dataDir, "logs");
  }

  isActive(projectKey: string): boolean {
    return this.activeByLane.has(projectKey);
  }

  getActiveTask(projectKey: string): TaskRecord | undefined {
    const active = this.activeByLane.get(projectKey);
    return active ? this.state.getTask(active.taskId) : undefined;
  }

  async startTask(input: StartTaskInput): Promise<TaskRecord> {
    const project = this.getProject(input.projectKey);
    const workspacePath = input.workspacePath ?? project.path;
    const lane = input.lane ?? input.projectKey;
    if (this.activeByLane.has(lane)) {
      const activeTask = this.getActiveTask(input.projectKey);
      throw new Error(`Lane ${lane} already has a running task${activeTask ? `: ${activeTask.id}` : ""}`);
    }

    if (!fs.existsSync(workspacePath)) {
      throw new Error(`Workspace path does not exist: ${workspacePath}`);
    }

    const id = makeTaskId();
    const summaryFile = path.join(this.logsDir, `${id}.summary.md`);
    const logFile = path.join(this.logsDir, `${id}.log`);
    const beforeCommit = await this.getGitHead(workspacePath);

    const task: TaskRecord = {
      id,
      projectKey: input.projectKey,
      missionId: input.missionId,
      role: input.role,
      lane,
      workspacePath,
      userId: input.userId,
      username: input.username,
      prompt: input.prompt,
      status: "running",
      startedAt: new Date().toISOString(),
      beforeCommit,
      logFile,
      summaryFile
    };
    this.state.addTask(task);

    const roleConfig = input.role ? project.roles?.[input.role] : undefined;
    const agent = roleConfig?.agent ?? project.agent;
    const agentConfig = project.agents?.[agent] ?? defaultAgentConfig(agent);
    const finalPrompt = buildAgentPrompt(input.prompt, {
      role: input.role,
      rolePrompt: input.rolePrompt ?? roleConfig?.prompt,
      canModify: input.canModify ?? roleConfig?.canModify,
      missionId: input.missionId
    });
    const args = agentConfig.args.map((arg) =>
      arg
        .replaceAll("{workspace}", workspacePath)
        .replaceAll("{summaryFile}", summaryFile)
    );

    appendLog(logFile, `Task ${id}\nProject: ${input.projectKey}\nMission: ${input.missionId ?? "-"}\nRole: ${input.role ?? "-"}\nLane: ${lane}\nWorkspace: ${workspacePath}\nAgent: ${agent}\nStarted: ${task.startedAt}\n\nPrompt:\n${input.prompt}\n\n--- agent output ---\n`);

    const child = spawn(agentConfig.command, args, {
      cwd: workspacePath,
      env: { ...process.env, AGENT_TELEGRAM_BRIDGE_TASK_ID: id },
      stdio: ["pipe", "pipe", "pipe"]
    });

    this.activeByLane.set(lane, { taskId: id, process: child });

    let lastProgressAt = 0;
    const sendMaybeProgress = async (chunk: string) => {
      const now = Date.now();
      if (!input.onProgress) return;
      if (now - lastProgressAt < this.env.streamProgressSeconds * 1000) return;
      lastProgressAt = now;
      const latest = this.state.getTask(id);
      if (latest) await input.onProgress(latest, chunk);
    };

    child.stdout.on("data", (buffer: Buffer) => {
      const text = buffer.toString();
      appendLog(logFile, text);
      void sendMaybeProgress(text);
    });

    child.stderr.on("data", (buffer: Buffer) => {
      const text = buffer.toString();
      appendLog(logFile, text);
      void sendMaybeProgress(text);
    });

    child.on("error", (err) => {
      appendLog(logFile, `\n[process error] ${String(err)}\n`);
    });

    const timer = setTimeout(() => {
      appendLog(logFile, `\n[timeout] Killing task after ${this.env.taskTimeoutMinutes} minutes\n`);
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
    }, this.env.taskTimeoutMinutes * 60_000);

    child.stdin.write(finalPrompt);
    child.stdin.end();

    child.on("close", async (code) => {
      clearTimeout(timer);
      this.activeByLane.delete(lane);
      const afterCommit = await this.getGitHead(workspacePath);
      const summary = await this.buildPostRunSummary(project, workspacePath, summaryFile, logFile);
      const status = code === 0 ? "success" : "failed";
      const finished = this.state.updateTask(id, {
        status,
        finishedAt: new Date().toISOString(),
        exitCode: code,
        afterCommit,
        lastSummary: summary
      });
      if (finished && input.onFinish) await input.onFinish(finished);
    });

    return task;
  }

  stopTask(projectKey: string): boolean {
    return this.stopLane(projectKey);
  }

  stopLane(lane: string): boolean {
    const active = this.activeByLane.get(lane);
    if (!active) return false;
    active.process.kill("SIGTERM");
    this.state.updateTask(active.taskId, { status: "cancelled", finishedAt: new Date().toISOString() });
    this.activeByLane.delete(lane);
    return true;
  }

  stopMission(missionId: string): number {
    let stopped = 0;
    for (const lane of Array.from(this.activeByLane.keys())) {
      if (lane.startsWith(`mission:${missionId}:`) && this.stopLane(lane)) stopped += 1;
    }
    return stopped;
  }

  async getDiff(projectKey: string): Promise<string> {
    const project = this.getProject(projectKey);
    const stat = await runShell("git diff --stat", project.path, 60_000);
    const diff = await runShell("git diff -- .", project.path, 60_000);
    const untracked = await runShell("git ls-files --others --exclude-standard", project.path, 60_000);
    return [
      "--- git diff --stat ---",
      stat.stdout || stat.stderr || "No stat.",
      "\n--- untracked files ---",
      untracked.stdout || "No untracked files.",
      "\n--- git diff -- . ---",
      diff.stdout || diff.stderr || "No diff."
    ].join("\n");
  }

  async getStatus(projectKey: string): Promise<string> {
    const project = this.getProject(projectKey);
    const branch = await runShell("git branch --show-current", project.path, 30_000);
    const status = await runShell("git status --short", project.path, 30_000);
    const head = await this.getGitHead(project.path);
    return [
      `Project: ${projectKey}`,
      `Path: ${project.path}`,
      `Agent: ${project.agent}`,
      `Branch: ${(branch.stdout || "").trim() || "unknown"}`,
      `HEAD: ${head || "not a git repo"}`,
      "",
      status.stdout.trim() || "Рабочее дерево чистое."
    ].join("\n");
  }

  async runDeploy(projectKey: string): Promise<string> {
    const project = this.getProject(projectKey);
    if (!project.deploy?.enabled || !project.deploy.command) {
      throw new Error(`Deploy is disabled for project ${projectKey}`);
    }
    const result = await runShell(project.deploy.command, project.path, this.env.taskTimeoutMinutes * 60_000);
    return [
      `Command: ${project.deploy.command}`,
      `Exit code: ${result.code}`,
      project.deploy.url ? `URL: ${project.deploy.url}` : undefined,
      "",
      "--- stdout ---",
      result.stdout || "",
      "--- stderr ---",
      result.stderr || ""
    ].filter(Boolean).join("\n");
  }

  async rollbackToBefore(taskId: string): Promise<string> {
    const task = this.state.getTask(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    if (!task.beforeCommit) throw new Error(`Task ${taskId} has no beforeCommit checkpoint`);
    const project = this.getProject(task.projectKey);
    const result = await runShell(`git reset --hard ${shellQuote(task.beforeCommit)}`, project.path, 120_000);
    return [
      `Rollback task: ${taskId}`,
      `Project: ${task.projectKey}`,
      `Target commit: ${task.beforeCommit}`,
      `Exit code: ${result.code}`,
      "",
      result.stdout,
      result.stderr
    ].join("\n");
  }

  tailLog(taskId: string, maxBytes = 20_000): string {
    const task = this.state.getTask(taskId);
    if (!task) throw new Error(`Task not found: ${taskId}`);
    return readTail(task.logFile, maxBytes);
  }

  getProject(projectKey: string): ProjectConfig {
    const project = this.appConfig.projects[projectKey];
    if (!project) throw new Error(`Unknown project: ${projectKey}`);
    return project;
  }

  async runChecks(projectKey: string): Promise<string> {
    const project = this.getProject(projectKey);
    const checks = project.checks ?? [];
    if (checks.length === 0) return "Для проекта не настроены checks.";

    const parts: string[] = [];
    for (const command of checks) {
      const result = await runShell(command, project.path, this.env.taskTimeoutMinutes * 60_000);
      parts.push(`$ ${command}\nexit=${result.code}\n${result.stdout}\n${result.stderr}`);
      if (result.code !== 0) break;
    }
    return parts.join("\n---\n");
  }

  private async getGitHead(cwd: string): Promise<string | null> {
    const result = await runShell("git rev-parse HEAD", cwd, 30_000);
    if (result.code !== 0) return null;
    return result.stdout.trim() || null;
  }

  private async buildPostRunSummary(project: ProjectConfig, workspacePath: string, summaryFile: string, logFile: string): Promise<string> {
    let summary = "";
    if (fs.existsSync(summaryFile)) {
      summary = fs.readFileSync(summaryFile, "utf8").trim();
    }
    if (!summary) {
      summary = readTail(logFile, 6_000).trim();
    }

    const status = await runShell("git status --short", workspacePath, 30_000);
    const stat = await runShell("git diff --stat", workspacePath, 30_000);

    return [
      summary,
      "",
      "--- workspace ---",
      workspacePath,
      "",
      "--- git status --short ---",
      status.stdout.trim() || "Рабочее дерево чистое.",
      "",
      "--- git diff --stat ---",
      stat.stdout.trim() || "Нет diff-статистики."
    ].join("\n").trim();
  }
}

function makeTaskId(): string {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${rand}`;
}

function defaultAgentConfig(agent: "claude" | "codex") {
  if (agent === "claude") {
    return { command: "claude", args: ["--print", "--output-format", "text"] };
  }
  return {
    command: "codex",
    args: [
      "exec",
      "--cd",
      "{workspace}",
      "--sandbox",
      "workspace-write",
      "--ask-for-approval",
      "never",
      "--output-last-message",
      "{summaryFile}",
      "--json",
      "-"
    ]
  };
}
