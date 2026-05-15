import fs from "node:fs";
import { Buffer } from "node:buffer";
import type { Server as HttpServer } from "node:http";
import { Telegraf, Markup, type Context } from "telegraf";
import { loadAppConfig, loadEnv } from "./config.js";
import { StateStore } from "./state.js";
import { TaskManager } from "./taskManager.js";
import { MissionManager } from "./missionManager.js";
import { formatTaskCard, htmlEscape, trimForTelegram } from "./format.js";
import { installAgentOnServer, prepareServerEnvironment, probeServer, saveApiKeyOnServer } from "./remote.js";
import { startMiniAppServer } from "./miniapp.js";
import type { AgentKind, ServerProfile, SshAuthType } from "./types.js";

const env = loadEnv();
const appConfig = loadAppConfig(env.configPath);
const state = new StateStore(env.dataDir);
const tasks = new TaskManager(env, appConfig, state);
const missions = new MissionManager(appConfig, state, tasks, env.dataDir);
const bot = new Telegraf(env.telegramBotToken);

const pendingActions = new Map<string, { userId: number; type: "deploy" | "rollback"; projectKey: string; taskId?: string; createdAt: number }>();
type ServerWizardStep = "name" | "host" | "port" | "username" | "auth_type" | "password";
interface ServerWizardDraft {
  step: ServerWizardStep;
  name?: string;
  host?: string;
  port?: number;
  username?: string;
  authType?: SshAuthType;
  password?: string;
}

type PendingInputKind =
  | { type: "serverWizard"; draft: ServerWizardDraft }
  | { type: "loginKey"; serverId: string; agent: AgentKind };

const pendingInputs = new Map<number, PendingInputKind>();
const menuKeyboard = Markup.keyboard([
  ["🧠 Mini App", "🧩 Projects", "🖥 Servers"],
  ["📝 Task", "🚀 Mission", "📚 Missions"],
  ["👥 Roles", "🧩 Patches", "📊 Status"],
  ["📡 Probe", "🧰 Prepare", "🧪 Checks"],
  ["📜 Logs", "🛑 Stop", "❓ Help"]
]).resize();
const menuButtonLabels = new Set([
  "🧠 Mini App",
  "🧩 Projects",
  "🖥 Servers",
  "📡 Probe",
  "🧰 Prepare",
  "📝 Task",
  "🚀 Mission",
  "📚 Missions",
  "👥 Roles",
  "🧩 Patches",
  "📊 Status",
  "🧪 Checks",
  "📜 Logs",
  "🛑 Stop",
  "❓ Help"
]);
let miniAppServer: HttpServer | undefined;

function userId(ctx: Context): number | undefined {
  return ctx.from?.id;
}

function username(ctx: Context): string | undefined {
  return ctx.from?.username || ctx.from?.first_name || undefined;
}

function isAllowed(ctx: Context): boolean {
  const id = userId(ctx);
  return typeof id === "number" && env.allowedTelegramIds.has(id);
}

bot.use(async (ctx, next) => {
  if (!isAllowed(ctx)) {
    const id = userId(ctx);
    await ctx.reply(`⛔ Доступ закрыт. Ваш Telegram ID: ${id ?? "unknown"}. Добавьте его в ALLOWED_TELEGRAM_IDS на сервере.`);
    return;
  }
  return next();
});

bot.catch(async (err, ctx) => {
  console.error("Telegram handler error:", err);
  try {
    await ctx.reply(`❌ Ошибка обработки команды: ${String(err instanceof Error ? err.message : err)}`);
  } catch (replyErr) {
    console.error("Failed to send error reply:", replyErr);
  }
});

function getSelectedProjectByUser(userId: number): string {
  const selected = state.getSelectedProject(userId);
  if (selected && appConfig.projects[selected]) return selected;
  if (env.defaultProject && appConfig.projects[env.defaultProject]) return env.defaultProject;
  const first = Object.keys(appConfig.projects)[0];
  if (!first) throw new Error("No projects configured");
  return first;
}

function getSelectedProject(ctx: Context): string {
  return getSelectedProjectByUser(userId(ctx)!);
}

function getSelectedServer(ctx: Context): ServerProfile | undefined {
  const id = userId(ctx)!;
  const selected = state.getSelectedServer(id);
  if (!selected) return undefined;
  return state.getServer(id, selected);
}

function parseKeyValue(input: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of input.split(/\s+/)) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim().toLowerCase();
    const value = part.slice(idx + 1).trim();
    if (!key || !value) continue;
    out[key] = value;
  }
  return out;
}

function parseAgentName(input: string): AgentKind | undefined {
  const normalized = input.trim().toLowerCase();
  if (normalized === "codex") return "codex";
  if (normalized === "claude") return "claude";
  return undefined;
}

function parseMissionInput(input: string): { goal: string; roles?: string[] } {
  const match = input.match(/^roles=([a-zA-Z0-9_,.-]+)\s+([\s\S]+)$/);
  if (!match) return { goal: input.trim() };
  return {
    roles: match[1].split(",").map((role) => role.trim()).filter(Boolean),
    goal: match[2].trim()
  };
}

async function sendLong(ctx: Context, text: string, filename = "output.txt") {
  const trimmed = text.trim() || "Пустой вывод.";
  if (trimmed.length <= env.maxTelegramMessageChars) {
    await ctx.reply(`<pre>${htmlEscape(trimmed)}</pre>`, { parse_mode: "HTML" });
    return;
  }
  await ctx.replyWithDocument({ source: Buffer.from(trimmed, "utf8"), filename } as any);
}

async function replyMarkdownLike(ctx: Context, text: string) {
  await ctx.reply(trimForTelegram(text, env.maxTelegramMessageChars));
}

function formatMissionCard(missionId: string): string {
  const mission = state.getMission(missionId);
  if (!mission) return `Mission not found: ${missionId}`;
  return [
    `🧠 <b>Mission ${htmlEscape(mission.id)}</b>`,
    `🧩 Project: ${htmlEscape(mission.projectKey)}`,
    `📌 Status: ${htmlEscape(mission.status)}`,
    `🎯 Goal: ${htmlEscape(trimForTelegram(mission.goal, 600))}`,
    `👥 Roles: ${htmlEscape(mission.roles.join(", "))}`,
    `🧾 Tasks: ${mission.taskIds.length}`,
    `⏱ Start: ${htmlEscape(mission.startedAt)}`,
    mission.finishedAt ? `🏁 Finish: ${htmlEscape(mission.finishedAt)}` : undefined,
    mission.error ? `❌ Error: ${htmlEscape(mission.error)}` : undefined
  ].filter(Boolean).join("\n");
}

function formatRoles(projectKey: string): string {
  const project = appConfig.projects[projectKey]!;
  const defaults = new Set(project.mission?.defaultRoles ?? []);
  const lines = Object.entries(missions.getRoleCatalog(projectKey)).map(([key, role]) => {
    const mark = defaults.has(key) ? "✅" : "▫️";
    const mode = role.canModify ? "write" : "read";
    return `${mark} ${key} · ${role.name ?? key} · ${mode}\n${role.prompt ?? ""}`;
  });
  return [`Project: ${projectKey}`, `Default roles: ${Array.from(defaults).join(", ") || "auto"}`, "", ...lines].join("\n");
}

function missionForUser(ctx: Context, arg?: string) {
  const mission = arg ? state.getMission(arg) : state.getLastMission(getSelectedProject(ctx));
  if (!mission || mission.userId !== ctx.from?.id) return undefined;
  return mission;
}

function formatMissionTasks(missionId: string): string {
  const mission = state.getMission(missionId);
  if (!mission) return `Mission not found: ${missionId}`;
  const lines = mission.taskIds.map((taskId) => {
    const task = state.getTask(taskId);
    if (!task) return `${taskId} · missing`;
    return `${task.id} · ${task.role ?? "-"} · ${task.status} · ${task.startedAt}${task.patchFile ? `\npatch: ${task.patchFile}` : ""}`;
  });
  return [`Mission: ${mission.id}`, `Goal: ${mission.goal}`, "", ...(lines.length ? lines : ["Задач пока нет."])].join("\n");
}

function formatMissionPatches(missionId: string): string {
  const mission = state.getMission(missionId);
  if (!mission) return `Mission not found: ${missionId}`;
  const patches = mission.taskIds
    .map((taskId) => state.getTask(taskId))
    .filter((task) => task?.patchFile)
    .map((task) => `${task!.role ?? task!.id}: ${task!.patchFile}`);
  return [
    `Mission: ${mission.id}`,
    "",
    patches.length ? patches.join("\n") : "Patch-файлов для этой mission пока нет."
  ].join("\n");
}

function parseCommandText(ctx: Context): string {
  const message = ctx.message;
  if (!message || !("text" in message)) return "";
  return message.text.replace(/^\/\S+\s*/, "").trim();
}

function miniAppUrlForUser(userId: number): string | undefined {
  if (!env.miniAppPublicUrl) return undefined;
  const glue = env.miniAppPublicUrl.includes("?") ? "&" : "?";
  return `${env.miniAppPublicUrl}${glue}userId=${encodeURIComponent(String(userId))}`;
}

async function sendMainMenu(ctx: Context): Promise<void> {
  const id = userId(ctx)!;
  const link = miniAppUrlForUser(id);
  await ctx.reply("Control Menu\nВыбирай кнопки снизу или команды.", menuKeyboard);
  if (link) {
    await ctx.reply(
      "Mini App",
      Markup.inlineKeyboard([[Markup.button.webApp("🚀 Open Mini App", link)]])
    );
  }
}

bot.start(async (ctx) => {
  await ctx.reply(
    [
      "🤖 Agent Telegram Bridge запущен.",
      "",
      "Главные команды:",
      "/whoami — показать ваш Telegram ID",
      "/quickstart — короткий сценарий работы",
      "/commands — список команд по разделам",
      "/menu — открыть красивое меню",
      "/miniapp — открыть Mini App ссылкой",
      "/projects — список проектов",
      "/use <project> — выбрать проект",
      "/servers — список SSH серверов",
      "/server_add — добавить SSH сервер (wizard)",
      "/server_use <id> — выбрать SSH сервер",
      "/server_probe — проверить codex/claude/node на сервере",
      "/server_prepare — подготовить сервер (node/npm/tmux/ssh)",
      "/server_install <codex|claude> — установить агент на сервер",
      "/server_login <codex|claude> [api=<KEY>] — залогинить агент на сервере",
      "/server_ssh — показать SSH команду",
      "/task <текст> — поставить задачу агенту",
      "/mission <цель> — запустить multi-agent mission",
      "/mission roles=leader,designer,marketer,builder <цель> — mission с ролями",
      "/roles — роли текущего проекта",
      "/missions — список mission",
      "/mission_status [id] — статус mission",
      "/mission_tasks [id] — задачи ролей",
      "/mission_logs [missionId] — отчёт mission",
      "/mission_stop [missionId] — остановить mission",
      "/patches [missionId] — patch-файлы mission",
      "/status — статус проекта",
      "/diff — показать изменения",
      "/logs — последние логи",
      "/checks — запустить checks из projects.yml",
      "/deploy — запросить деплой с подтверждением",
      "/rollback — откат к checkpoint последней задачи с подтверждением",
      "/stop — остановить активную задачу"
    ].join("\n")
  );
  await sendMainMenu(ctx);
});

bot.help(async (ctx) => {
  await ctx.reply(
    [
      "Команды:",
      "/projects",
      "/quickstart",
      "/commands",
      "/menu",
      "/miniapp",
      "/use <project>",
      "/servers",
      "/server_add",
      "/server_use <id>",
      "/server_probe",
      "/server_prepare",
      "/server_install <codex|claude>",
      "/server_login <codex|claude> [api=<KEY>]",
      "/server_ssh",
      "/server_cancel",
      "/task <текст задачи>",
      "/mission <цель>",
      "/roles",
      "/missions",
      "/mission_status [missionId]",
      "/mission_tasks [missionId]",
      "/mission_logs [missionId]",
      "/mission_stop [missionId]",
      "/patches [missionId]",
      "/status",
      "/tasks",
      "/logs [taskId]",
      "/diff",
      "/checks",
      "/deploy",
      "/rollback [taskId]",
      "/stop",
      "/whoami"
    ].join("\n")
  );
  await sendMainMenu(ctx);
});

bot.command("whoami", async (ctx) => {
  await ctx.reply(`Ваш Telegram ID: ${ctx.from.id}`);
});

bot.command("menu", async (ctx) => {
  await sendMainMenu(ctx);
});

bot.command("miniapp", async (ctx) => {
  const link = miniAppUrlForUser(ctx.from.id);
  if (!link) {
    await ctx.reply(
      [
        "Mini App кнопка не настроена.",
        "Укажи MINI_APP_PUBLIC_URL в .env (публичный https://.../mini-app).",
        `Локально: http://${env.miniAppBindHost}:${env.miniAppPort}/mini-app?userId=${ctx.from.id}`
      ].join("\n")
    );
    return;
  }
  await ctx.reply("Открыть Mini App", Markup.inlineKeyboard([[Markup.button.webApp("🚀 Open Mini App", link)]]));
});

bot.command("server_add", async (ctx) => {
  pendingInputs.set(ctx.from.id, { type: "serverWizard", draft: { step: "name" } });
  await ctx.reply(
    [
      "Добавляем сервер. Ответь одним сообщением на каждый шаг.",
      "Шаг 1/6: имя сервера (например prod-eu).",
      "Отмена: /server_cancel"
    ].join("\n")
  );
});

bot.command("server_cancel", async (ctx) => {
  pendingInputs.delete(ctx.from.id);
  await ctx.reply("Ввод сервера/ключа отменён.");
});

bot.command("servers", async (ctx) => {
  const servers = state.listServers(ctx.from.id);
  if (servers.length === 0) {
    await ctx.reply("Серверов пока нет. Добавь: /server_add");
    return;
  }
  const selected = getSelectedServer(ctx)?.id;
  const lines = servers.map((server) => {
    const mark = server.id === selected ? "✅" : "▫️";
    const auth = server.authType === "password" ? "password" : "ssh-key";
    return `${mark} ${server.id} · ${server.name} · ${server.username}@${server.host}:${server.port} · ${auth}`;
  });
  await ctx.reply(lines.join("\n"));
});

bot.command("server_use", async (ctx) => {
  const query = parseCommandText(ctx).trim();
  if (!query) {
    await ctx.reply("Использование: /server_use <serverId|name>");
    return;
  }
  const servers = state.listServers(ctx.from.id);
  const found = servers.find((server) => server.id === query || server.name === query);
  if (!found) {
    await ctx.reply(`Сервер не найден: ${query}. Список: /servers`);
    return;
  }
  state.setSelectedServer(ctx.from.id, found.id);
  await ctx.reply(`✅ Выбран сервер: ${found.id} (${found.username}@${found.host}:${found.port})`);
});

bot.command("server_probe", async (ctx) => {
  const server = getSelectedServer(ctx);
  if (!server) {
    await ctx.reply("Сначала выбери сервер: /servers и /server_use <id>");
    return;
  }
  await ctx.reply(`🔎 Проверяю сервер ${server.id} (${server.username}@${server.host}:${server.port})...`);
  const result = await probeServer(server);
  if (!result.sshOk) {
    await sendLong(
      ctx,
      [
        `SSH подключение не удалось к ${server.username}@${server.host}:${server.port}.`,
        `exit=${result.raw.code}`,
        "",
        result.raw.stderr || result.raw.stdout || "Нет деталей."
      ].join("\n"),
      `${server.id}.probe-error.txt`
    );
    return;
  }

  const lines = [
    `✅ SSH ok: ${server.username}@${server.host}:${server.port}`,
    `node: ${result.hasNode ? "yes" : "no"}`,
    `npm: ${result.hasNpm ? "yes" : "no"}`,
    `tmux: ${result.hasTmux ? "yes" : "no"}`,
    `codex: ${result.hasCodex ? "yes" : "no"}`,
    `claude: ${result.hasClaude ? "yes" : "no"}`
  ];
  if (!result.hasNode || !result.hasNpm || !result.hasTmux) {
    lines.push("");
    lines.push("База окружения не полная. Выполни: /server_prepare");
  }
  if (!result.hasCodex || !result.hasClaude) {
    lines.push("");
    lines.push("Установка:");
    if (!result.hasCodex) lines.push("/server_install codex");
    if (!result.hasClaude) lines.push("/server_install claude");
  }
  lines.push("");
  lines.push("Логин:");
  lines.push("/server_login codex");
  lines.push("/server_login claude");
  await ctx.reply(lines.join("\n"));
});

bot.command("server_prepare", async (ctx) => {
  const server = getSelectedServer(ctx);
  if (!server) {
    await ctx.reply("Сначала выбери сервер: /server_use <id>");
    return;
  }
  await ctx.reply(`🧰 Подготавливаю ${server.id}: node/npm/tmux/ssh...`);
  const prepared = await prepareServerEnvironment(server);
  if (prepared.code === 0) {
    await sendLong(ctx, `✅ Базовая подготовка завершена.\n\n${prepared.stdout || prepared.stderr || "done"}`, `${server.id}.prepare.txt`);
    return;
  }
  await sendLong(ctx, `❌ Подготовка сервера завершилась с ошибкой (exit=${prepared.code}).\n\n${prepared.stderr || prepared.stdout || "no details"}`, `${server.id}.prepare-error.txt`);
});

bot.command("server_install", async (ctx) => {
  const server = getSelectedServer(ctx);
  if (!server) {
    await ctx.reply("Сначала выбери сервер: /server_use <id>");
    return;
  }
  const agent = parseAgentName(parseCommandText(ctx));
  if (!agent) {
    await ctx.reply("Использование: /server_install <codex|claude>");
    return;
  }
  await ctx.reply(`📦 Устанавливаю ${agent} на ${server.id}...`);
  const installed = await installAgentOnServer(server, agent);
  if (installed.code === 0) {
    await sendLong(ctx, `✅ ${agent} установлен.\n\n${installed.stdout || installed.stderr || "done"}`, `${server.id}.${agent}.install.txt`);
    return;
  }
  const fallback = [
    `❌ Установка ${agent} завершилась с ошибкой (exit=${installed.code}).`,
    "",
    "Проверь Node.js + npm на сервере.",
    "Linux команды: sudo apt update && sudo apt install -y nodejs npm tmux",
    "",
    installed.stderr || installed.stdout || "Нет деталей."
  ].join("\n");
  await sendLong(ctx, fallback, `${server.id}.${agent}.install-error.txt`);
});

bot.command("server_ssh", async (ctx) => {
  const server = getSelectedServer(ctx);
  if (!server) {
    await ctx.reply("Сначала выбери сервер: /server_use <id>");
    return;
  }
  const command = `ssh -p ${server.port} ${server.username}@${server.host}`;
  await ctx.reply(`SSH: ${command}`);
});

bot.command("server_login", async (ctx) => {
  const server = getSelectedServer(ctx);
  if (!server) {
    await ctx.reply("Сначала выбери сервер: /server_use <id>");
    return;
  }
  const args = parseCommandText(ctx);
  const [agentRaw, ...rest] = args.split(/\s+/).filter(Boolean);
  const agent = parseAgentName(agentRaw ?? "");
  if (!agent) {
    await ctx.reply("Использование: /server_login <codex|claude> [api=<KEY>]");
    return;
  }
  const kv = parseKeyValue(rest.join(" "));
  const apiKey = kv.api;
  if (apiKey) {
    await ctx.reply(`🔐 Сохраняю API key для ${agent} на ${server.id}...`);
    const saved = await saveApiKeyOnServer(server, agent, apiKey);
    if (saved.code === 0) {
      await ctx.reply(`✅ Ключ сохранён. Переподключись по SSH и выполни: source ~/.profile`);
    } else {
      await sendLong(ctx, `❌ Не удалось сохранить ключ.\n\n${saved.stderr || saved.stdout || "no details"}`, `${server.id}.${agent}.login-error.txt`);
    }
    return;
  }

  pendingInputs.set(ctx.from.id, { type: "loginKey", serverId: server.id, agent });
  const loginCommand =
    agent === "codex"
      ? `ssh -t -p ${server.port} ${server.username}@${server.host} "codex login"`
      : `ssh -t -p ${server.port} ${server.username}@${server.host} "claude"  # потом введи /login`;
  await ctx.reply(
    [
      `Выбран ${agent} на ${server.id}.`,
      "Можно отправить API ключ следующим сообщением (без пробелов, одной строкой), я сохраню его на сервере.",
      "",
      "Либо залогинься вручную:",
      loginCommand,
      "",
      "Отмена ввода ключа: /server_cancel"
    ].join("\n")
  );
});

bot.command("projects", async (ctx) => {
  const selected = getSelectedProject(ctx);
  const lines = Object.entries(appConfig.projects).map(([key, project]) => {
    const mark = key === selected ? "✅" : "▫️";
    return `${mark} ${key} — ${project.name ?? project.path} — agent: ${project.agent}`;
  });
  await ctx.reply(lines.join("\n"));
});

bot.command("use", async (ctx) => {
  const key = parseCommandText(ctx);
  if (!key) {
    await ctx.reply("Укажи проект: /use <project>. Посмотреть список: /projects");
    return;
  }
  if (!appConfig.projects[key]) {
    await ctx.reply(`Проект не найден: ${key}. Посмотреть список: /projects`);
    return;
  }
  state.setSelectedProject(ctx.from.id, key);
  await ctx.reply(`✅ Выбран проект: ${key}`);
});

bot.command("task", async (ctx) => {
  const prompt = parseCommandText(ctx);
  if (!prompt) {
    await ctx.reply("Напиши задачу после команды: /task исправь кнопку на главной");
    return;
  }
  await createTaskFromPrompt(ctx, prompt);
});

bot.command("mission", async (ctx) => {
  const raw = parseCommandText(ctx);
  if (!raw) {
    await ctx.reply("Напиши цель после команды: /mission запусти лендинг и план привлечения первых лидов");
    return;
  }
  const projectKey = getSelectedProject(ctx);
  const parsed = parseMissionInput(raw);
  const mission = missions.startMission({
    projectKey,
    userId: ctx.from.id,
    username: username(ctx),
    goal: parsed.goal,
    roles: parsed.roles,
    onEvent: async (message) => {
      await ctx.reply(trimForTelegram(message, 1200));
    },
    onTaskProgress: async (record, chunk) => {
      await ctx.reply(`⏳ ${record.missionId}/${record.role ?? record.id} работает...\n\n${trimForTelegram(chunk.trim(), 900)}`);
    },
    onFinish: async (record) => {
      await ctx.reply(`${formatMissionCard(record.id)}\n\n<pre>${htmlEscape(trimForTelegram(record.summary || "Нет summary.", env.maxTelegramMessageChars - 800))}</pre>`, { parse_mode: "HTML" });
    }
  });
  await ctx.reply(
    [
      "🚀 Multi-agent mission запущена",
      "",
      formatMissionCard(mission.id),
      "",
      "Смотреть список: /missions",
      `Отчёт: /mission_logs ${mission.id}`
    ].join("\n"),
    { parse_mode: "HTML" }
  );
});

bot.command("missions", async (ctx) => {
  const records = state.listMissions(10).filter((mission) => mission.userId === ctx.from.id);
  if (records.length === 0) {
    await ctx.reply("Mission пока нет. Запуск: /mission <цель>");
    return;
  }
  await ctx.reply(records.map((m) => `${m.id} · ${m.projectKey} · ${m.status} · roles=${m.roles.join(",")} · tasks=${m.taskIds.length}`).join("\n"));
});

bot.command("roles", async (ctx) => {
  await sendLong(ctx, formatRoles(getSelectedProject(ctx)), "roles.txt");
});

bot.command("mission_status", async (ctx) => {
  const mission = missionForUser(ctx, parseCommandText(ctx));
  if (!mission) {
    await ctx.reply("Mission не найдена. Используй /missions и /mission_status <missionId>.");
    return;
  }
  await ctx.reply(formatMissionCard(mission.id), { parse_mode: "HTML" });
});

bot.command("mission_tasks", async (ctx) => {
  const mission = missionForUser(ctx, parseCommandText(ctx));
  if (!mission) {
    await ctx.reply("Mission не найдена. Используй /missions и /mission_tasks <missionId>.");
    return;
  }
  await sendLong(ctx, formatMissionTasks(mission.id), `${mission.id}.tasks.txt`);
});

bot.command("mission_logs", async (ctx) => {
  const arg = parseCommandText(ctx);
  const mission = arg ? state.getMission(arg) : state.getLastMission(getSelectedProject(ctx));
  if (!mission || mission.userId !== ctx.from.id) {
    await ctx.reply("Mission не найдена. Используй /missions и /mission_logs <missionId>.");
    return;
  }
  const taskBlocks = mission.taskIds
    .map((taskId) => state.getTask(taskId))
    .filter(Boolean)
    .map((task) => `## ${task!.role ?? task!.id} · ${task!.status}\n${task!.lastSummary || tasks.tailLog(task!.id, 4_000)}`)
    .join("\n\n");
  await sendLong(
    ctx,
    [formatMissionCard(mission.id).replace(/<[^>]+>/g, ""), "", mission.summary || taskBlocks || "Отчёт пока пуст."].join("\n"),
    `${mission.id}.mission.txt`
  );
});

bot.command("patches", async (ctx) => {
  const mission = missionForUser(ctx, parseCommandText(ctx));
  if (!mission) {
    await ctx.reply("Mission не найдена. Используй /missions и /patches <missionId>.");
    return;
  }
  await sendLong(ctx, formatMissionPatches(mission.id), `${mission.id}.patches.txt`);
});

bot.command("mission_stop", async (ctx) => {
  const arg = parseCommandText(ctx);
  const mission = arg ? state.getMission(arg) : state.getLastMission(getSelectedProject(ctx));
  if (!mission || mission.userId !== ctx.from.id) {
    await ctx.reply("Mission не найдена. Используй /missions и /mission_stop <missionId>.");
    return;
  }
  const stopped = tasks.stopMission(mission.id);
  state.updateMission(mission.id, {
    status: "cancelled",
    finishedAt: new Date().toISOString(),
    error: stopped > 0 ? `Stopped ${stopped} running role task(s)` : "No running role tasks"
  });
  await ctx.reply(`🛑 Mission ${mission.id} остановлена. Остановлено процессов: ${stopped}`);
});

bot.command("quickstart", async (ctx) => {
  await ctx.reply(
    [
      "Быстрый старт:",
      "1. /projects — проверь проект",
      "2. /use <project> — выбери проект",
      "3. /roles — посмотри роли команды",
      "4. /mission <цель> — запусти автономную mission",
      "5. /mission_status — смотри состояние",
      "6. /mission_logs — итоговый отчёт",
      "7. /diff и /checks — проверка результата",
      "8. /deploy — деплой только после подтверждения"
    ].join("\n")
  );
});

bot.command("commands", async (ctx) => {
  await ctx.reply(
    [
      "Главное:",
      "/menu, /miniapp, /quickstart",
      "",
      "Проекты:",
      "/projects, /use <project>, /status, /diff, /checks",
      "",
      "Задачи:",
      "/task <text>, /tasks, /logs [taskId], /stop",
      "",
      "Missions:",
      "/mission <goal>",
      "/mission roles=leader,frontend,builder <goal>",
      "/roles, /missions, /mission_status [id], /mission_tasks [id], /mission_logs [id], /patches [id], /mission_stop [id]",
      "",
      "Сервер:",
      "/servers, /server_add, /server_use <id>, /server_probe, /server_prepare, /server_install <codex|claude>, /server_login <codex|claude>"
    ].join("\n")
  );
});

bot.command("status", async (ctx) => {
  const projectKey = getSelectedProject(ctx);
  const active = tasks.getActiveTask(projectKey);
  const status = await tasks.getStatus(projectKey);
  await sendLong(ctx, `${active ? `Active task: ${active.id}\n\n` : ""}${status}`, "status.txt");
});

bot.command("tasks", async (ctx) => {
  const records = state.listTasks(10);
  if (records.length === 0) {
    await ctx.reply("Задач пока нет.");
    return;
  }
  await ctx.reply(records.map((t) => `${t.id} · ${t.projectKey} · ${t.status} · ${t.startedAt}`).join("\n"));
});

bot.command("logs", async (ctx) => {
  const arg = parseCommandText(ctx);
  const task = arg ? state.getTask(arg) : state.getLastTask(getSelectedProject(ctx));
  if (!task) {
    await ctx.reply("Логи не найдены: задач пока нет или taskId неверный.");
    return;
  }
  await sendLong(ctx, tasks.tailLog(task.id), `${task.id}.log`);
});

bot.command("diff", async (ctx) => {
  const projectKey = getSelectedProject(ctx);
  const diff = await tasks.getDiff(projectKey);
  await sendLong(ctx, diff, `${projectKey}.diff.txt`);
});

bot.command("checks", async (ctx) => {
  const projectKey = getSelectedProject(ctx);
  await ctx.reply(`🧪 Запускаю checks для ${projectKey}...`);
  const result = await tasks.runChecks(projectKey);
  await sendLong(ctx, result, `${projectKey}.checks.txt`);
});

bot.command("deploy", async (ctx) => {
  const projectKey = getSelectedProject(ctx);
  const project = appConfig.projects[projectKey]!;
  if (!project.deploy?.enabled || !project.deploy.command) {
    await ctx.reply(`Deploy отключен для ${projectKey}. Включи deploy.enabled и deploy.command в projects.yml.`);
    return;
  }
  const actionId = makeActionId();
  pendingActions.set(actionId, { userId: ctx.from.id, type: "deploy", projectKey, createdAt: Date.now() });
  await ctx.reply(
    [
      `⚠️ Подтвердить деплой проекта ${projectKey}?`,
      `Команда: ${project.deploy.command}`,
      project.deploy.url ? `URL: ${project.deploy.url}` : ""
    ].filter(Boolean).join("\n"),
    Markup.inlineKeyboard([
      Markup.button.callback("✅ Deploy", `action:${actionId}:approve`),
      Markup.button.callback("❌ Cancel", `action:${actionId}:reject`)
    ])
  );
});

bot.command("rollback", async (ctx) => {
  const arg = parseCommandText(ctx);
  const projectKey = getSelectedProject(ctx);
  const task = arg ? state.getTask(arg) : state.getLastTask(projectKey);
  if (!task) {
    await ctx.reply("Не нашёл задачу для rollback. Используй /tasks и /rollback <taskId>.");
    return;
  }
  if (!task.beforeCommit) {
    await ctx.reply(`У задачи ${task.id} нет git checkpoint.`);
    return;
  }
  const actionId = makeActionId();
  pendingActions.set(actionId, { userId: ctx.from.id, type: "rollback", projectKey: task.projectKey, taskId: task.id, createdAt: Date.now() });
  await ctx.reply(
    [`⚠️ Подтвердить rollback?`, `Project: ${task.projectKey}`, `Task: ${task.id}`, `Commit: ${task.beforeCommit}`].join("\n"),
    Markup.inlineKeyboard([
      Markup.button.callback("✅ Rollback", `action:${actionId}:approve`),
      Markup.button.callback("❌ Cancel", `action:${actionId}:reject`)
    ])
  );
});

bot.command("stop", async (ctx) => {
  const projectKey = getSelectedProject(ctx);
  const stopped = tasks.stopTask(projectKey);
  await ctx.reply(stopped ? `🛑 Задача в ${projectKey} остановлена.` : `Активной задачи в ${projectKey} нет.`);
});

bot.action(/^action:([^:]+):(approve|reject)$/, async (ctx) => {
  const [, actionId, decision] = ctx.match;
  const pending = pendingActions.get(actionId);
  if (!pending) {
    await ctx.answerCbQuery("Action expired or not found");
    return;
  }
  if (ctx.from.id !== pending.userId) {
    await ctx.answerCbQuery("Not your action");
    return;
  }
  pendingActions.delete(actionId);
  if (decision === "reject") {
    await ctx.editMessageText("❌ Действие отменено.");
    return;
  }

  await ctx.editMessageText(`⏳ Выполняю ${pending.type} для ${pending.projectKey}...`);
  try {
    if (pending.type === "deploy") {
      const result = await tasks.runDeploy(pending.projectKey);
      await sendLong(ctx, `✅ Deploy завершён\n\n${result}`, `${pending.projectKey}.deploy.txt`);
    } else {
      if (!pending.taskId) throw new Error("Missing taskId for rollback");
      const result = await tasks.rollbackToBefore(pending.taskId);
      await sendLong(ctx, `✅ Rollback завершён\n\n${result}`, `${pending.projectKey}.rollback.txt`);
    }
  } catch (err) {
    await ctx.reply(`❌ Ошибка: ${String(err instanceof Error ? err.message : err)}`);
  }
});

bot.on("text", async (ctx) => {
  const text = ctx.message.text.trim();
  if (text.startsWith("/")) return;
  if (await handlePendingInput(ctx, text)) return;
  if (await handleMenuButtonPress(ctx, text)) return;
  if (!env.textMessagesCreateTasks) return;
  await createTaskFromPrompt(ctx, text);
});

async function handleMenuButtonPress(ctx: Context, text: string): Promise<boolean> {
  if (!menuButtonLabels.has(text)) return false;

  if (text === "🧠 Mini App") {
    const link = miniAppUrlForUser(ctx.from!.id);
    if (!link) {
      await ctx.reply("Mini App не настроен. Укажи MINI_APP_PUBLIC_URL в .env.");
      return true;
    }
    await ctx.reply("Открыть Mini App", Markup.inlineKeyboard([[Markup.button.webApp("🚀 Open Mini App", link)]]));
    return true;
  }

  if (text === "🧩 Projects") {
    const selected = getSelectedProject(ctx);
    const lines = Object.entries(appConfig.projects).map(([key, project]) => {
      const mark = key === selected ? "✅" : "▫️";
      return `${mark} ${key} — ${project.name ?? project.path} — agent: ${project.agent}`;
    });
    await ctx.reply(lines.join("\n"));
    return true;
  }

  if (text === "🖥 Servers") {
    const servers = state.listServers(ctx.from!.id);
    if (servers.length === 0) {
      await ctx.reply("Серверов пока нет. Добавь: /server_add");
      return true;
    }
    const selected = getSelectedServer(ctx)?.id;
    const lines = servers.map((server) => {
      const mark = server.id === selected ? "✅" : "▫️";
      const auth = server.authType === "password" ? "password" : "ssh-key";
      return `${mark} ${server.id} · ${server.name} · ${server.username}@${server.host}:${server.port} · ${auth}`;
    });
    await ctx.reply(lines.join("\n"));
    return true;
  }

  if (text === "📡 Probe") {
    const server = getSelectedServer(ctx);
    if (!server) {
      await ctx.reply("Сначала выбери сервер: /server_use <id>");
      return true;
    }
    await ctx.reply(`🔎 Проверяю сервер ${server.id} (${server.username}@${server.host}:${server.port})...`);
    const result = await probeServer(server);
    if (!result.sshOk) {
      await sendLong(
        ctx,
        [
          `SSH подключение не удалось к ${server.username}@${server.host}:${server.port}.`,
          `exit=${result.raw.code}`,
          "",
          result.raw.stderr || result.raw.stdout || "Нет деталей."
        ].join("\n"),
        `${server.id}.probe-error.txt`
      );
      return true;
    }
    await ctx.reply(
      [
        `✅ SSH ok: ${server.username}@${server.host}:${server.port}`,
        `node: ${result.hasNode ? "yes" : "no"}`,
        `npm: ${result.hasNpm ? "yes" : "no"}`,
        `tmux: ${result.hasTmux ? "yes" : "no"}`,
        `codex: ${result.hasCodex ? "yes" : "no"}`,
        `claude: ${result.hasClaude ? "yes" : "no"}`
      ].join("\n")
    );
    return true;
  }

  if (text === "🧰 Prepare") {
    const server = getSelectedServer(ctx);
    if (!server) {
      await ctx.reply("Сначала выбери сервер: /server_use <id>");
      return true;
    }
    await ctx.reply(`🧰 Подготавливаю ${server.id}: node/npm/tmux/ssh...`);
    const prepared = await prepareServerEnvironment(server);
    await sendLong(
      ctx,
      prepared.code === 0
        ? `✅ Базовая подготовка завершена.\n\n${prepared.stdout || prepared.stderr || "done"}`
        : `❌ Подготовка сервера завершилась с ошибкой (exit=${prepared.code}).\n\n${prepared.stderr || prepared.stdout || "no details"}`,
      prepared.code === 0 ? `${server.id}.prepare.txt` : `${server.id}.prepare-error.txt`
    );
    return true;
  }

  if (text === "📝 Task") {
    await ctx.reply("Отправь задачу командой `/task ...` или просто текстом следующим сообщением.", { parse_mode: "Markdown" });
    return true;
  }

  if (text === "🚀 Mission") {
    await ctx.reply("Запуск: `/mission ...`\nПример: `/mission сделать лендинг продукта и план привлечения первых лидов`", { parse_mode: "Markdown" });
    return true;
  }

  if (text === "📚 Missions") {
    const records = state.listMissions(10).filter((mission) => mission.userId === ctx.from!.id);
    if (records.length === 0) {
      await ctx.reply("Mission пока нет. Запуск: /mission <цель>");
      return true;
    }
    await ctx.reply(records.map((m) => `${m.id} · ${m.projectKey} · ${m.status} · roles=${m.roles.join(",")} · tasks=${m.taskIds.length}`).join("\n"));
    return true;
  }

  if (text === "👥 Roles") {
    await sendLong(ctx, formatRoles(getSelectedProject(ctx)), "roles.txt");
    return true;
  }

  if (text === "🧩 Patches") {
    const mission = missionForUser(ctx);
    if (!mission) {
      await ctx.reply("Mission пока нет. Запуск: /mission <цель>");
      return true;
    }
    await sendLong(ctx, formatMissionPatches(mission.id), `${mission.id}.patches.txt`);
    return true;
  }

  if (text === "📊 Status") {
    const projectKey = getSelectedProject(ctx);
    const active = tasks.getActiveTask(projectKey);
    const status = await tasks.getStatus(projectKey);
    await sendLong(ctx, `${active ? `Active task: ${active.id}\n\n` : ""}${status}`, "status.txt");
    return true;
  }

  if (text === "🧪 Checks") {
    const projectKey = getSelectedProject(ctx);
    await ctx.reply(`🧪 Запускаю checks для ${projectKey}...`);
    const result = await tasks.runChecks(projectKey);
    await sendLong(ctx, result, `${projectKey}.checks.txt`);
    return true;
  }

  if (text === "📜 Logs") {
    const task = state.getLastTask(getSelectedProject(ctx));
    if (!task) {
      await ctx.reply("Логи не найдены: задач пока нет.");
      return true;
    }
    await sendLong(ctx, tasks.tailLog(task.id), `${task.id}.log`);
    return true;
  }

  if (text === "🛑 Stop") {
    const projectKey = getSelectedProject(ctx);
    const stopped = tasks.stopTask(projectKey);
    await ctx.reply(stopped ? `🛑 Задача в ${projectKey} остановлена.` : `Активной задачи в ${projectKey} нет.`);
    return true;
  }

  if (text === "❓ Help") {
    await ctx.reply("Открой /quickstart для сценария или /commands для полного списка команд.");
    await sendMainMenu(ctx);
    return true;
  }

  return false;
}

async function handlePendingInput(ctx: Context, text: string): Promise<boolean> {
  const uid = ctx.from?.id;
  if (!uid) return false;
  const pending = pendingInputs.get(uid);
  if (!pending) return false;

  if (pending.type === "loginKey") {
    const server = state.getServer(uid, pending.serverId);
    if (!server) {
      pendingInputs.delete(uid);
      await ctx.reply("Сервер для логина не найден. Повтори /server_login.");
      return true;
    }
    pendingInputs.delete(uid);
    await ctx.reply(`🔐 Сохраняю API key для ${pending.agent} на ${server.id}...`);
    const saved = await saveApiKeyOnServer(server, pending.agent, text.trim());
    if (saved.code === 0) {
      await ctx.reply(`✅ Ключ сохранён на ${server.id}. Выполни по SSH: source ~/.profile`);
    } else {
      await sendLong(ctx, `❌ Ошибка сохранения ключа.\n\n${saved.stderr || saved.stdout || "no details"}`, `${server.id}.${pending.agent}.login-error.txt`);
    }
    return true;
  }

  const draft = pending.draft;
  if (draft.step === "name") {
    if (text.length < 2) {
      await ctx.reply("Имя слишком короткое. Введи имя сервера (минимум 2 символа).");
      return true;
    }
    draft.name = text;
    draft.step = "host";
    await ctx.reply("Шаг 2/6: host или IP (например 203.0.113.10 или my-vps.example.com).");
    return true;
  }

  if (draft.step === "host") {
    draft.host = text;
    draft.step = "port";
    await ctx.reply("Шаг 3/6: SSH порт (обычно 22).");
    return true;
  }

  if (draft.step === "port") {
    const port = Number(text);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      await ctx.reply("Порт должен быть целым числом 1..65535. Попробуй снова.");
      return true;
    }
    draft.port = port;
    draft.step = "username";
    await ctx.reply("Шаг 4/6: SSH username (например root, ubuntu, deploy).");
    return true;
  }

  if (draft.step === "username") {
    draft.username = text;
    draft.step = "auth_type";
    await ctx.reply("Шаг 5/6: тип auth — key или password.");
    return true;
  }

  if (draft.step === "auth_type") {
    const value = text.toLowerCase();
    if (value !== "key" && value !== "password") {
      await ctx.reply("Введи `key` или `password`.");
      return true;
    }
    draft.authType = value;
    if (value === "password") {
      draft.step = "password";
      await ctx.reply("Шаг 6/6: SSH пароль (будет сохранён в локальном state.json).");
      return true;
    }
    const server = finalizeServerDraft(uid, draft);
    pendingInputs.delete(uid);
    state.upsertServer(server);
    state.setSelectedServer(uid, server.id);
    await ctx.reply(
      [
        `✅ Сервер сохранён и выбран: ${server.id}`,
        `${server.username}@${server.host}:${server.port}`,
        `Auth: ${server.authType}`,
        "",
        "Дальше: /server_prepare, потом /server_probe"
      ].join("\n")
    );
    return true;
  }

  if (draft.step === "password") {
    if (!text.trim()) {
      await ctx.reply("Пароль не должен быть пустым. Введи пароль ещё раз.");
      return true;
    }
    draft.password = text;
    const server = finalizeServerDraft(uid, draft);
    pendingInputs.delete(uid);
    state.upsertServer(server);
    state.setSelectedServer(uid, server.id);
    await ctx.reply(
      [
        `✅ Сервер сохранён и выбран: ${server.id}`,
        `${server.username}@${server.host}:${server.port}`,
        `Auth: ${server.authType}`,
        "",
        "Дальше: /server_prepare, потом /server_probe"
      ].join("\n")
    );
    return true;
  }

  return false;
}

async function createTaskFromPrompt(ctx: Context, prompt: string) {
  const projectKey = getSelectedProject(ctx);
  try {
    const task = await tasks.startTask({
      projectKey,
      userId: ctx.from!.id,
      username: username(ctx),
      prompt,
      onProgress: async (record, chunk) => {
        await ctx.reply(`⏳ ${record.id} работает...\n\n${trimForTelegram(chunk.trim(), 1200)}`);
      },
      onFinish: async (record) => {
        const project = appConfig.projects[record.projectKey];
        const card = formatTaskCard(record, project);
        const summary = record.lastSummary || "Нет summary.";
        await ctx.reply(`${card}\n\n<pre>${htmlEscape(trimForTelegram(summary, env.maxTelegramMessageChars - card.length - 50))}</pre>`, { parse_mode: "HTML" });
      }
    });
    await ctx.reply(
      `🚀 Задача запущена\n\n${formatTaskCard(task, appConfig.projects[projectKey])}`,
      { parse_mode: "HTML" }
    );
  } catch (err) {
    await ctx.reply(`❌ Не удалось запустить задачу: ${String(err instanceof Error ? err.message : err)}`);
  }
}

function makeActionId(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

function finalizeServerDraft(userId: number, draft: ServerWizardDraft): ServerProfile {
  if (!draft.name || !draft.host || !draft.port || !draft.username || !draft.authType) {
    throw new Error("Incomplete server setup draft");
  }
  const now = new Date().toISOString();
  return {
    id: `srv_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
    ownerUserId: userId,
    name: draft.name,
    host: draft.host,
    port: draft.port,
    username: draft.username,
    authType: draft.authType,
    password: draft.authType === "password" ? (draft.password ?? "") : undefined,
    createdAt: now,
    updatedAt: now
  };
}

async function main() {
  fs.mkdirSync(env.dataDir, { recursive: true });
  miniAppServer = startMiniAppServer({
    env,
    appConfig,
    state,
    tasks,
    missions,
    getSelectedProjectByUser
  });

  await bot.telegram.setMyCommands([
    { command: "menu", description: "Открыть меню кнопок" },
    { command: "miniapp", description: "Открыть Mini App" },
    { command: "quickstart", description: "Быстрый сценарий работы" },
    { command: "commands", description: "Все команды по разделам" },
    { command: "projects", description: "Список проектов" },
    { command: "use", description: "Выбрать проект" },
    { command: "servers", description: "Список SSH серверов" },
    { command: "server_add", description: "Добавить SSH сервер" },
    { command: "server_use", description: "Выбрать SSH сервер" },
    { command: "server_probe", description: "Проверить codex/claude на сервере" },
    { command: "server_prepare", description: "Подготовить node/npm/tmux/ssh" },
    { command: "server_install", description: "Установить codex/claude на сервере" },
    { command: "server_login", description: "Логин API для codex/claude на сервере" },
    { command: "server_ssh", description: "Показать SSH команду" },
    { command: "server_cancel", description: "Отменить ввод сервера/ключа" },
    { command: "task", description: "Поставить задачу агенту" },
    { command: "mission", description: "Запустить multi-agent mission" },
    { command: "roles", description: "Показать роли проекта" },
    { command: "missions", description: "Список mission" },
    { command: "mission_status", description: "Статус mission" },
    { command: "mission_tasks", description: "Задачи внутри mission" },
    { command: "mission_logs", description: "Отчёт mission" },
    { command: "patches", description: "Patch-файлы mission" },
    { command: "mission_stop", description: "Остановить mission" },
    { command: "status", description: "Статус проекта" },
    { command: "diff", description: "Показать git diff" },
    { command: "logs", description: "Показать логи" },
    { command: "checks", description: "Запустить проверки" },
    { command: "deploy", description: "Деплой с подтверждением" },
    { command: "rollback", description: "Откат с подтверждением" },
    { command: "stop", description: "Остановить задачу" },
    { command: "whoami", description: "Показать Telegram ID" }
  ]);

  if (env.miniAppPublicUrl) {
    try {
      await bot.telegram.callApi("setChatMenuButton", {
        menu_button: {
          type: "web_app",
          text: "Control",
          web_app: { url: env.miniAppPublicUrl }
        }
      });
    } catch (err) {
      console.error("Failed to set chat menu button:", err);
    }
  }

  await bot.launch();
  console.log("Agent Telegram Bridge is running");
}

process.once("SIGINT", () => {
  bot.stop("SIGINT");
  miniAppServer?.close();
});
process.once("SIGTERM", () => {
  bot.stop("SIGTERM");
  miniAppServer?.close();
});

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
