import fs from "node:fs";
import path from "node:path";
import type { AppConfig, AgentRoleConfig, MissionRecord, TaskRecord } from "./types.js";
import { StateStore } from "./state.js";
import { TaskManager } from "./taskManager.js";
import { runShell, shellQuote } from "./shell.js";

export interface StartMissionInput {
  projectKey: string;
  userId: number;
  username?: string;
  goal: string;
  roles?: string[];
  onEvent?: (message: string) => Promise<void>;
  onTaskProgress?: (task: TaskRecord, chunk: string) => Promise<void>;
  onFinish?: (mission: MissionRecord) => Promise<void>;
}

interface PatchIntegration {
  role: string;
  taskId: string;
  worktreePath?: string;
  patchFile?: string;
  applied: boolean;
  empty?: boolean;
  error?: string;
}

const defaultRoles: Record<string, AgentRoleConfig> = {
  leader: {
    name: "Leader",
    canModify: false,
    prompt: "Разбей цель на рабочие потоки, риски, зависимости и порядок выполнения. Верни конкретный execution plan для остальных ролей."
  },
  product: {
    name: "Product",
    canModify: false,
    prompt: "Уточни ценность продукта, пользователя, core flows, MVP scope, ограничения и критерии готовности."
  },
  designer: {
    name: "Designer",
    canModify: false,
    prompt: "Продумай UX/UI, структуру экранов, состояния, визуальный тон и конкретные рекомендации для реализации."
  },
  marketer: {
    name: "Marketer",
    canModify: false,
    prompt: "Сформулируй позиционирование, оффер, каналы продвижения, первые кампании, тексты и метрики."
  },
  support: {
    name: "Support",
    canModify: false,
    prompt: "Подготовь базу поддержки: частые вопросы, сценарии ответов, эскалации, риски для клиентов."
  },
  qa: {
    name: "QA",
    canModify: false,
    prompt: "Определи тест-план, рискованные зоны, smoke checks, edge cases и критерии приёмки."
  },
  frontend: {
    name: "Frontend",
    canModify: true,
    prompt: "Реализуй frontend/UI часть в своём изолированном workspace. Фокус на экранах, UX, состояниях, адаптивности и визуальной полировке."
  },
  backend: {
    name: "Backend",
    canModify: true,
    prompt: "Реализуй backend/API/data часть в своём изолированном workspace. Фокус на логике, интеграциях, хранении данных и проверках."
  },
  content: {
    name: "Content",
    canModify: true,
    prompt: "Реализуй тексты, контент, FAQ, маркетинговые блоки и сообщения в своём изолированном workspace."
  },
  builder: {
    name: "Builder",
    canModify: true,
    prompt: "Финальный интегратор. Проверь уже применённые патчи от write-ролей, исправь конфликты/шероховатости, запусти проверки и верни итоговый отчёт."
  }
};

export class MissionManager {
  constructor(
    private readonly appConfig: AppConfig,
    private readonly state: StateStore,
    private readonly tasks: TaskManager,
    private readonly dataDir: string
  ) {}

  startMission(input: StartMissionInput): MissionRecord {
    const project = this.appConfig.projects[input.projectKey];
    if (!project) throw new Error(`Unknown project: ${input.projectKey}`);

    const id = makeMissionId();
    const roles = normalizeRoles(input.roles ?? project.mission?.defaultRoles ?? Object.keys(project.roles ?? {}).filter(Boolean));
    const mission: MissionRecord = {
      id,
      projectKey: input.projectKey,
      userId: input.userId,
      username: input.username,
      goal: input.goal,
      status: "running",
      roles,
      taskIds: [],
      startedAt: new Date().toISOString()
    };
    this.state.addMission(mission);

    void this.runMission(mission, input).catch(async (err) => {
      const failed = this.state.updateMission(mission.id, {
        status: "failed",
        finishedAt: new Date().toISOString(),
        error: String(err instanceof Error ? err.message : err)
      });
      if (failed && input.onFinish) await input.onFinish(failed);
    });

    return mission;
  }

  getRoleCatalog(projectKey: string): Record<string, AgentRoleConfig> {
    return { ...defaultRoles, ...(this.appConfig.projects[projectKey]?.roles ?? {}) };
  }

  private async runMission(mission: MissionRecord, input: StartMissionInput): Promise<void> {
    const project = this.appConfig.projects[mission.projectKey]!;
    const maxParallel = Math.max(1, Math.min(project.mission?.maxParallel ?? 4, 8));
    const rolesByMode = mission.roles.reduce(
      (acc, role) => {
        const config = this.getRoleConfig(mission.projectKey, role);
        if ((config.canModify ?? false) && role !== "builder") acc.writeRoles.push(role);
        else if (role !== "builder") acc.researchRoles.push(role);
        return acc;
      },
      { researchRoles: [] as string[], writeRoles: [] as string[] }
    );
    const researchRoles = rolesByMode.researchRoles;
    const writeRoles = rolesByMode.writeRoles;

    await input.onEvent?.(`🧠 Mission ${mission.id}: запускаю роли ${researchRoles.join(", ") || "builder"}...`);
    const completed: TaskRecord[] = [];
    const integrations: PatchIntegration[] = [];

    for (let i = 0; i < researchRoles.length; i += maxParallel) {
      const batch = researchRoles.slice(i, i + maxParallel);
      const results = await Promise.all(batch.map((role) => this.runRoleTask(mission, role, input, false)));
      completed.push(...results);
      if (this.isCancelled(mission.id)) return;
    }

    if (writeRoles.length > 0) {
      const canUseWorktrees = await this.canUseWorktrees(mission.projectKey);
      if (canUseWorktrees) {
        await input.onEvent?.(`🌿 Mission ${mission.id}: поднимаю отдельные git worktree для ${writeRoles.join(", ")}...`);
      } else {
        await input.onEvent?.(`⚠️ Mission ${mission.id}: git worktree недоступен, write-роли выполню последовательно в основном workspace.`);
      }

      for (let i = 0; i < writeRoles.length; i += maxParallel) {
        const batch = writeRoles.slice(i, i + maxParallel);
        const results = canUseWorktrees
          ? await Promise.all(batch.map((role) => this.runWorktreeRole(mission, role, input, completed)))
          : await this.runSequentialWriteBatch(mission, batch, input, completed);

        for (const result of results) {
          completed.push(result.task);
          if (result.integration) integrations.push(result.integration);
        }
        if (this.isCancelled(mission.id)) return;
      }

      if (integrations.length > 0) {
        await input.onEvent?.(`🧩 Mission ${mission.id}: применяю patch-файлы в основной проект...`);
        for (const integration of integrations) {
          if (!integration.patchFile || integration.empty || integration.error) continue;
          const applied = await this.applyPatch(mission.projectKey, integration.patchFile);
          integration.applied = applied.applied;
          integration.error = applied.error;
          await input.onEvent?.(
            applied.applied
              ? `✅ patch ${integration.role} применён`
              : `⚠️ patch ${integration.role} не применился: ${applied.error || "unknown error"}`
          );
        }
      }
    }

    if (mission.roles.includes("builder")) {
      await input.onEvent?.(`🛠 Mission ${mission.id}: передаю всё builder-агенту для финальной интеграции...`);
      completed.push(await this.runRoleTask(mission, "builder", input, true, completed, integrations));
    }

    if (this.isCancelled(mission.id)) return;
    const latestMission = this.state.getMission(mission.id) ?? mission;
    const summary = buildMissionSummary(latestMission, completed, integrations);
    const hasPatchFailure = integrations.some((item) => Boolean(item.error) || (!item.empty && !item.applied));
    const finished = this.state.updateMission(mission.id, {
      status: completed.some((task) => task.status === "failed") || hasPatchFailure ? "failed" : "success",
      finishedAt: new Date().toISOString(),
      summary
    });
    if (finished && input.onFinish) await input.onFinish(finished);
  }

  private async runRoleTask(
    mission: MissionRecord,
    role: string,
    input: StartMissionInput,
    canModify: boolean,
    priorTasks: TaskRecord[] = [],
    integrations: PatchIntegration[] = [],
    workspacePath?: string
  ): Promise<TaskRecord> {
    const roleConfig = this.getRoleConfig(mission.projectKey, role);
    const prompt = buildRolePrompt(mission.goal, role, priorTasks, integrations);
    await input.onEvent?.(`▶️ ${mission.id}/${role}: старт`);

    return new Promise<TaskRecord>((resolve, reject) => {
      this.tasks.startTask({
        projectKey: mission.projectKey,
        missionId: mission.id,
        role,
        rolePrompt: roleConfig.prompt,
        canModify: roleConfig.canModify ?? canModify,
        lane: `mission:${mission.id}:${role}`,
        workspacePath,
        userId: input.userId,
        username: input.username,
        prompt,
        onProgress: input.onTaskProgress,
        onFinish: async (task) => {
          const current = this.state.getMission(mission.id);
          if (current && !current.taskIds.includes(task.id)) {
            this.state.updateMission(mission.id, { taskIds: [...current.taskIds, task.id] });
          }
          await input.onEvent?.(`✅ ${mission.id}/${role}: ${task.status}`);
          resolve(task);
        }
      }).then((task) => {
        const current = this.state.getMission(mission.id);
        if (current && !current.taskIds.includes(task.id)) {
          this.state.updateMission(mission.id, { taskIds: [...current.taskIds, task.id] });
        }
      }).catch(reject);
    });
  }

  private getRoleConfig(projectKey: string, role: string): AgentRoleConfig {
    const projectRole = this.appConfig.projects[projectKey]?.roles?.[role];
    return { ...defaultRoles[role], ...projectRole };
  }

  private async runWorktreeRole(
    mission: MissionRecord,
    role: string,
    input: StartMissionInput,
    priorTasks: TaskRecord[]
  ): Promise<{ task: TaskRecord; integration?: PatchIntegration }> {
    const worktreePath = await this.createWorktree(mission.projectKey, mission.id, role);
    const task = await this.runRoleTask(mission, role, input, true, priorTasks, [], worktreePath);
    if (task.status !== "success") {
      return {
        task,
        integration: {
          role,
          taskId: task.id,
          worktreePath,
          applied: false,
          error: `Task status: ${task.status}`
        }
      };
    }

    const integration = await this.createPatch(mission.id, role, task.id, worktreePath);
    this.state.updateTask(task.id, { patchFile: integration.patchFile });
    return { task, integration };
  }

  private async runSequentialWriteBatch(
    mission: MissionRecord,
    roles: string[],
    input: StartMissionInput,
    priorTasks: TaskRecord[]
  ): Promise<Array<{ task: TaskRecord; integration?: PatchIntegration }>> {
    const out: Array<{ task: TaskRecord; integration?: PatchIntegration }> = [];
    for (const role of roles) {
      out.push({ task: await this.runRoleTask(mission, role, input, true, priorTasks) });
    }
    return out;
  }

  private async canUseWorktrees(projectKey: string): Promise<boolean> {
    const project = this.appConfig.projects[projectKey]!;
    if (project.mission?.useWorktrees === false) return false;
    const inside = await runShell("git rev-parse --is-inside-work-tree", project.path, 30_000);
    if (inside.code !== 0 || inside.stdout.trim() !== "true") return false;
    const clean = await runShell("git status --porcelain", project.path, 30_000);
    return clean.code === 0 && clean.stdout.trim() === "";
  }

  private async createWorktree(projectKey: string, missionId: string, role: string): Promise<string> {
    const project = this.appConfig.projects[projectKey]!;
    const safeMission = sanitizeSegment(missionId);
    const safeRole = sanitizeSegment(role);
    const root = path.join(this.dataDir, "worktrees", safeMission);
    fs.mkdirSync(root, { recursive: true });
    const worktreePath = path.join(root, safeRole);
    const branch = `mission/${safeMission}/${safeRole}`;
    const result = await runShell(
      `git worktree add -B ${shellQuote(branch)} ${shellQuote(worktreePath)} HEAD`,
      project.path,
      120_000
    );
    if (result.code !== 0) {
      throw new Error(`Failed to create worktree for ${role}: ${result.stderr || result.stdout}`);
    }
    return worktreePath;
  }

  private async createPatch(missionId: string, role: string, taskId: string, worktreePath: string): Promise<PatchIntegration> {
    await runShell("git add -N .", worktreePath, 60_000);
    const diff = await runShell("git diff --binary HEAD -- .", worktreePath, 120_000);
    const patchRoot = path.join(this.dataDir, "patches");
    fs.mkdirSync(patchRoot, { recursive: true });
    const patchFile = path.join(patchRoot, `${sanitizeSegment(missionId)}-${sanitizeSegment(role)}-${taskId}.patch`);
    fs.writeFileSync(patchFile, diff.stdout || "");
    return {
      role,
      taskId,
      worktreePath,
      patchFile,
      applied: false,
      empty: (diff.stdout || "").trim().length === 0,
      error: diff.code === 0 ? undefined : diff.stderr || "git diff failed"
    };
  }

  private async applyPatch(projectKey: string, patchFile: string): Promise<{ applied: boolean; error?: string }> {
    const project = this.appConfig.projects[projectKey]!;
    const stat = fs.statSync(patchFile);
    if (stat.size === 0) return { applied: true };
    const result = await runShell(`git apply --3way --whitespace=nowarn ${shellQuote(patchFile)}`, project.path, 120_000);
    if (result.code === 0) return { applied: true };
    return { applied: false, error: result.stderr || result.stdout || `git apply exited ${result.code}` };
  }

  private isCancelled(missionId: string): boolean {
    return this.state.getMission(missionId)?.status === "cancelled";
  }
}

function normalizeRoles(roles: string[]): string[] {
  const cleaned = roles.map((role) => role.trim().toLowerCase()).filter(Boolean);
  const unique = Array.from(new Set(cleaned.length > 0 ? cleaned : ["leader", "product", "designer", "marketer", "qa", "builder"]));
  return unique.includes("builder") ? unique : [...unique, "builder"];
}

function buildRolePrompt(goal: string, role: string, priorTasks: TaskRecord[], integrations: PatchIntegration[]): string {
  const prior = priorTasks
    .map((task) => `## ${task.role ?? task.id} (${task.status})\n${task.lastSummary || "Нет summary."}`)
    .join("\n\n");
  const patches = integrations
    .map((item) => `- ${item.role}: ${item.applied ? "applied" : "not applied"}${item.empty ? ", empty patch" : ""}${item.patchFile ? `, patch=${item.patchFile}` : ""}${item.error ? `, error=${item.error}` : ""}`)
    .join("\n");

  return [
    `Большая цель пользователя:\n${goal}`,
    "",
    `Текущая роль: ${role}.`,
    prior ? `\nКонтекст от уже завершённых агентов:\n${prior}` : "",
    patches ? `\nСтатус patch-интеграции:\n${patches}` : "",
    "",
    "Верни результат так, чтобы следующий агент мог сразу использовать его без дополнительных вопросов."
  ].join("\n");
}

function buildMissionSummary(mission: MissionRecord, tasks: TaskRecord[], integrations: PatchIntegration[]): string {
  const lines = [
    `Mission: ${mission.id}`,
    `Project: ${mission.projectKey}`,
    `Goal: ${mission.goal}`,
    "",
    "Patch integrations:"
  ];
  if (integrations.length === 0) {
    lines.push("No worktree patches.");
  } else {
    for (const item of integrations) {
      lines.push(`- ${item.role}: ${item.applied ? "applied" : "not applied"}${item.empty ? " (empty)" : ""}${item.patchFile ? `; patch=${item.patchFile}` : ""}${item.error ? `; error=${item.error}` : ""}`);
    }
  }
  lines.push(
    "",
    "Role results:"
  );
  for (const task of tasks) {
    lines.push(`\n## ${task.role ?? task.id} · ${task.status}`);
    lines.push(task.lastSummary || "Нет summary.");
  }
  return lines.join("\n").trim();
}

function makeMissionId(): string {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 6);
  return `m${stamp}-${rand}`;
}

function sanitizeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 80) || "item";
}
