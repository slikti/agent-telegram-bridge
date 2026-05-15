import fs from "node:fs";
import type { ProjectConfig, TaskRecord } from "./types.js";

export function htmlEscape(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function trimForTelegram(input: string, maxChars: number): string {
  if (input.length <= maxChars) return input;
  return `${input.slice(0, maxChars - 80)}\n\n…обрезано. Полный текст смотри в файле/логах.`;
}

export function taskTitle(task: TaskRecord): string {
  return `#${task.id} · ${task.projectKey} · ${task.status}`;
}

export function formatTaskCard(task: TaskRecord, project?: ProjectConfig): string {
  const lines = [
    `🧩 <b>${htmlEscape(taskTitle(task))}</b>`,
    `⏱ Старт: ${htmlEscape(task.startedAt)}`
  ];
  if (task.finishedAt) lines.push(`🏁 Финиш: ${htmlEscape(task.finishedAt)}`);
  if (typeof task.exitCode !== "undefined") lines.push(`🔢 Exit code: ${htmlEscape(String(task.exitCode))}`);
  if (project?.preview?.url) lines.push(`👀 Preview: ${htmlEscape(project.preview.url)}`);
  if (project?.deploy?.url) lines.push(`🚀 Deploy: ${htmlEscape(project.deploy.url)}`);
  if (task.beforeCommit) lines.push(`📌 Before: <code>${htmlEscape(task.beforeCommit.slice(0, 12))}</code>`);
  if (task.afterCommit) lines.push(`📌 After: <code>${htmlEscape(task.afterCommit.slice(0, 12))}</code>`);
  return lines.join("\n");
}

export function readTail(file: string, maxBytes = 20_000): string {
  if (!fs.existsSync(file)) return "Лог пока пуст.";
  const stat = fs.statSync(file);
  const start = Math.max(0, stat.size - maxBytes);
  const fd = fs.openSync(file, "r");
  try {
    const buffer = Buffer.alloc(stat.size - start);
    fs.readSync(fd, buffer, 0, buffer.length, start);
    return buffer.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

export interface AgentPromptOptions {
  role?: string;
  rolePrompt?: string;
  canModify?: boolean;
  missionId?: string;
}

export function buildAgentPrompt(userPrompt: string, options: AgentPromptOptions = {}): string {
  const roleLine = options.role
    ? `\nТвоя роль в multi-agent команде: ${options.role}.\n${options.rolePrompt ? `Инструкции роли:\n${options.rolePrompt}\n` : ""}`
    : "";
  const modifyRule = options.canModify === false
    ? "6. Это исследовательская роль: не изменяй файлы, не запускай write/destructive-команды, верни анализ, решения, артефакты и чёткие next steps."
    : "6. Можно менять файлы только если это нужно для задачи. Не деплой продакшн сам. Деплой выполняется отдельно через Telegram-команду /deploy после подтверждения пользователя.";
  const missionLine = options.missionId ? `\nMission ID: ${options.missionId}\n` : "";

  return `Ты работаешь как автономный agent внутри проекта на сервере пользователя.${roleLine}${missionLine}\nЗадача пользователя:\n${userPrompt}\n\nПравила выполнения:\n1. Сначала быстро осмотри проект и сделай только нужные действия.\n2. Не трогай секреты, .env, ключи, приватные токены.\n3. Не выполняй destructive-команды вроде rm -rf, reset --hard, drop database, если это явно не требуется задачей.\n4. После изменений или анализа запусти разумные проверки, если они есть и не требуют внешних секретов.\n5. В конце напиши краткий понятный отчёт на русском:\n   - что сделано;\n   - какие файлы затронуты или изучены;\n   - какие проверки запущены и результат;\n   - что нужно сделать дальше, если есть ручные шаги.\n${modifyRule}\n`;
}
