import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import dotenv from "dotenv";
import type { AppConfig, EnvConfig, ProjectConfig } from "./types.js";

dotenv.config();

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value.trim().length === 0) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value.trim();
}

function parseAllowedIds(raw: string): Set<number> {
  const ids = raw
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .map((v) => Number(v));

  if (ids.length === 0 || ids.some((id) => !Number.isSafeInteger(id))) {
    throw new Error("ALLOWED_TELEGRAM_IDS must contain comma-separated numeric Telegram user IDs");
  }

  return new Set(ids);
}

export function loadEnv(): EnvConfig {
  const telegramBotToken = requireEnv("TELEGRAM_BOT_TOKEN");
  const allowedTelegramIds = parseAllowedIds(requireEnv("ALLOWED_TELEGRAM_IDS"));

  return {
    telegramBotToken,
    allowedTelegramIds,
    defaultProject: process.env.DEFAULT_PROJECT?.trim() || undefined,
    configPath: process.env.CONFIG_PATH?.trim() || "./config/projects.yml",
    dataDir: process.env.DATA_DIR?.trim() || "./data",
    taskTimeoutMinutes: Number(process.env.TASK_TIMEOUT_MINUTES || 60),
    streamProgressSeconds: Number(process.env.STREAM_PROGRESS_SECONDS || 30),
    maxTelegramMessageChars: Number(process.env.MAX_TELEGRAM_MESSAGE_CHARS || 3800),
    textMessagesCreateTasks: (process.env.TEXT_MESSAGES_CREATE_TASKS || "true").toLowerCase() === "true",
    miniAppPublicUrl: process.env.MINI_APP_PUBLIC_URL?.trim() || undefined,
    miniAppBindHost: process.env.MINI_APP_BIND_HOST?.trim() || "127.0.0.1",
    miniAppPort: Number(process.env.MINI_APP_PORT || 8787)
  };
}

export function loadAppConfig(configPath: string): AppConfig {
  const resolved = path.resolve(configPath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Config file not found: ${resolved}`);
  }
  const raw = fs.readFileSync(resolved, "utf8");
  const parsed = YAML.parse(raw) as AppConfig;
  if (!parsed || typeof parsed !== "object" || !parsed.projects || typeof parsed.projects !== "object") {
    throw new Error("Config must contain a projects object");
  }

  for (const [key, project] of Object.entries(parsed.projects)) {
    validateProject(key, project);
  }

  return parsed;
}

function validateProject(key: string, project: ProjectConfig): void {
  if (!project.path) throw new Error(`Project ${key}: missing path`);
  if (project.agent !== "claude" && project.agent !== "codex") {
    throw new Error(`Project ${key}: agent must be claude or codex`);
  }
}
