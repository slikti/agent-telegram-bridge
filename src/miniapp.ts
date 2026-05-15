import http from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
import type { AppConfig, EnvConfig, MissionRecord, ServerProfile, TaskRecord } from "./types.js";
import type { StateStore } from "./state.js";
import type { TaskManager } from "./taskManager.js";
import type { MissionManager } from "./missionManager.js";
import { installAgentOnServer, prepareServerEnvironment, probeServer, saveApiKeyOnServer } from "./remote.js";

interface MiniAppDeps {
  env: EnvConfig;
  appConfig: AppConfig;
  state: StateStore;
  tasks: TaskManager;
  missions: MissionManager;
  getSelectedProjectByUser: (userId: number) => string;
}

type Json = Record<string, unknown>;

export function startMiniAppServer(deps: MiniAppDeps): http.Server {
  const server = http.createServer(async (req, res) => {
    try {
      await routeRequest(deps, req, res);
    } catch (err) {
      sendJson(res, 500, { ok: false, error: String(err instanceof Error ? err.message : err) });
    }
  });

  server.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(
        `Mini App server port is already in use: ${deps.env.miniAppBindHost}:${deps.env.miniAppPort}. ` +
        "Bridge will continue, but this process will not bind Mini App HTTP listener."
      );
      console.error(
        `Fix options: stop previous bridge process, or change MINI_APP_PORT (current: ${deps.env.miniAppPort}).`
      );
      return;
    }
    console.error("Mini App server error:", err);
  });

  server.listen(deps.env.miniAppPort, deps.env.miniAppBindHost, () => {
    console.log(`Mini App server listening on http://${deps.env.miniAppBindHost}:${deps.env.miniAppPort}`);
  });

  return server;
}

async function routeRequest(deps: MiniAppDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const method = req.method || "GET";
  const url = new URL(req.url || "/", "http://miniapp.local");
  const path = url.pathname;

  if (method === "GET" && path === "/health") {
    sendJson(res, 200, { ok: true });
    return;
  }
  if (method === "GET" && path === "/mini-app") {
    sendHtml(res, MINI_APP_HTML);
    return;
  }
  if (method === "GET" && path === "/mini-app/app.css") {
    sendCss(res, MINI_APP_CSS);
    return;
  }
  if (method === "GET" && path === "/mini-app/app.js") {
    sendJs(res, MINI_APP_JS);
    return;
  }
  if (path.startsWith("/setup")) {
    if (!isLoopbackRequest(req)) {
      sendJson(res, 403, { ok: false, error: "Setup page is allowed only from localhost" });
      return;
    }

    if (method === "GET" && path === "/setup") {
      sendHtml(res, SETUP_HTML);
      return;
    }
    if (method === "GET" && path === "/setup/app.css") {
      sendCss(res, SETUP_CSS);
      return;
    }
    if (method === "GET" && path === "/setup/app.js") {
      sendJs(res, SETUP_JS);
      return;
    }
    if (method === "GET" && path === "/setup/api/config") {
      sendJson(res, 200, buildSetupConfig(deps));
      return;
    }
    if (method === "POST" && path === "/setup/api/save") {
      const body = await readJson(req);
      const result = saveSetupConfig(deps, body);
      sendJson(res, 200, result);
      return;
    }
    sendJson(res, 404, { ok: false, error: "Unknown setup endpoint" });
    return;
  }

  if (!path.startsWith("/mini-app/api/")) {
    sendText(res, 404, "Not Found");
    return;
  }

  if (method === "GET" && path === "/mini-app/api/bootstrap") {
    const userId = parseUserId(url.searchParams.get("userId"));
    ensureAllowed(deps, userId);
    sendJson(res, 200, buildBootstrap(deps, userId));
    return;
  }

  if (method === "GET" && path === "/mini-app/api/tasks") {
    const userId = parseUserId(url.searchParams.get("userId"));
    ensureAllowed(deps, userId);
    const limit = clampInt(url.searchParams.get("limit"), 20, 1, 100);
    const tasks = deps.state
      .listTasks(100)
      .filter((task) => task.userId === userId)
      .slice(0, limit)
      .map(toTaskDto);
    sendJson(res, 200, { ok: true, tasks });
    return;
  }

  if (method === "GET" && path === "/mini-app/api/missions") {
    const userId = parseUserId(url.searchParams.get("userId"));
    ensureAllowed(deps, userId);
    const limit = clampInt(url.searchParams.get("limit"), 20, 1, 100);
    const missions = deps.state
      .listMissions(100)
      .filter((mission) => mission.userId === userId)
      .slice(0, limit)
      .map((mission) => toMissionDto(deps, mission));
    sendJson(res, 200, { ok: true, missions });
    return;
  }

  const body = await readJson(req);
  const userId = parseUserId(body.userId);
  ensureAllowed(deps, userId);

  if (method === "POST" && path === "/mini-app/api/project/select") {
    const key = String(body.projectKey || "");
    if (!deps.appConfig.projects[key]) throw new Error(`Unknown project: ${key}`);
    deps.state.setSelectedProject(userId, key);
    sendJson(res, 200, { ok: true, selectedProject: key });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/server/select") {
    const serverId = String(body.serverId || "");
    const server = deps.state.getServer(userId, serverId);
    if (!server) throw new Error(`Server not found: ${serverId}`);
    deps.state.setSelectedServer(userId, serverId);
    sendJson(res, 200, { ok: true, selectedServerId: serverId });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/chat") {
    const prompt = String(body.prompt || "").trim();
    if (!prompt) throw new Error("Prompt is required");
    const projectKey = deps.getSelectedProjectByUser(userId);
    const task = await deps.tasks.startTask({
      projectKey,
      userId,
      prompt
    });
    sendJson(res, 200, { ok: true, task: toTaskDto(task) });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/mission/start") {
    const goal = String(body.goal || "").trim();
    if (!goal) throw new Error("Mission goal is required");
    const roles = Array.isArray(body.roles)
      ? body.roles.map((role: unknown) => String(role).trim()).filter(Boolean)
      : undefined;
    const projectKey = deps.getSelectedProjectByUser(userId);
    const mission = deps.missions.startMission({
      projectKey,
      userId,
      goal,
      roles,
      onEvent: async () => {},
      onTaskProgress: async () => {}
    });
    sendJson(res, 200, { ok: true, mission: toMissionDto(deps, mission) });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/mission/stop") {
    const missionId = String(body.missionId || "").trim();
    const mission = missionId ? deps.state.getMission(missionId) : deps.state.getLastMission(deps.getSelectedProjectByUser(userId));
    if (!mission || mission.userId !== userId) throw new Error("Mission not found");
    const stopped = deps.tasks.stopMission(mission.id);
    const updated = deps.state.updateMission(mission.id, {
      status: "cancelled",
      finishedAt: new Date().toISOString(),
      error: stopped > 0 ? `Stopped ${stopped} running role task(s)` : "No running role tasks"
    }) ?? mission;
    sendJson(res, 200, { ok: true, stopped, mission: toMissionDto(deps, updated) });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/server/probe") {
    const server = requireSelectedServer(deps, userId);
    const result = await probeServer(server);
    sendJson(res, 200, { ok: true, result });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/server/prepare") {
    const server = requireSelectedServer(deps, userId);
    const result = await prepareServerEnvironment(server);
    sendJson(res, 200, { ok: result.code === 0, result });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/server/install") {
    const server = requireSelectedServer(deps, userId);
    const agent = String(body.agent || "");
    if (agent !== "codex" && agent !== "claude") throw new Error("agent must be codex or claude");
    const result = await installAgentOnServer(server, agent);
    sendJson(res, 200, { ok: result.code === 0, result });
    return;
  }

  if (method === "POST" && path === "/mini-app/api/server/login-key") {
    const server = requireSelectedServer(deps, userId);
    const agent = String(body.agent || "");
    if (agent !== "codex" && agent !== "claude") throw new Error("agent must be codex or claude");
    const apiKey = String(body.apiKey || "").trim();
    if (!apiKey) throw new Error("apiKey is required");
    const result = await saveApiKeyOnServer(server, agent, apiKey);
    sendJson(res, 200, { ok: result.code === 0, result });
    return;
  }

  sendJson(res, 404, { ok: false, error: "Unknown endpoint" });
}

function buildBootstrap(deps: MiniAppDeps, userId: number): Json {
  const selectedProject = deps.getSelectedProjectByUser(userId);
  const selectedServerId = deps.state.getSelectedServer(userId) || null;
  const servers = deps.state.listServers(userId).map(toServerDto);
  const projects = Object.entries(deps.appConfig.projects).map(([key, project]) => ({
    key,
    name: project.name || key,
    agent: project.agent,
    roles: Object.entries(deps.missions.getRoleCatalog(key)).map(([roleKey, role]) => ({
      key: roleKey,
      name: role.name || roleKey,
      canModify: Boolean(role.canModify)
    })),
    defaultRoles: project.mission?.defaultRoles ?? []
  }));
  const tasks = deps.state
    .listTasks(50)
    .filter((task) => task.userId === userId)
    .slice(0, 20)
    .map(toTaskDto);
  const missions = deps.state
    .listMissions(50)
    .filter((mission) => mission.userId === userId)
    .slice(0, 20)
    .map((mission) => toMissionDto(deps, mission));

  return {
    ok: true,
    user: { id: userId },
    selectedProject,
    selectedServerId,
    projects,
    servers,
    tasks,
    missions
  };
}

function toTaskDto(task: TaskRecord): Json {
  return {
    id: task.id,
    projectKey: task.projectKey,
    missionId: task.missionId || null,
    role: task.role || null,
    lane: task.lane || null,
    patchFile: task.patchFile || null,
    prompt: task.prompt,
    status: task.status,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt || null,
    lastSummary: task.lastSummary || null
  };
}

function toMissionDto(deps: MiniAppDeps, mission: MissionRecord): Json {
  const roleTasks = mission.taskIds
    .map((taskId) => deps.state.getTask(taskId))
    .filter(Boolean)
    .map((task) => toTaskDto(task!));
  return {
    id: mission.id,
    projectKey: mission.projectKey,
    goal: mission.goal,
    status: mission.status,
    roles: mission.roles,
    taskIds: mission.taskIds,
    tasks: roleTasks,
    startedAt: mission.startedAt,
    finishedAt: mission.finishedAt || null,
    summary: mission.summary || null,
    error: mission.error || null
  };
}

function toServerDto(server: ServerProfile): Json {
  return {
    id: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username,
    authType: server.authType
  };
}

function requireSelectedServer(deps: MiniAppDeps, userId: number): ServerProfile {
  const selected = deps.state.getSelectedServer(userId);
  if (!selected) throw new Error("No selected server");
  const server = deps.state.getServer(userId, selected);
  if (!server) throw new Error(`Selected server not found: ${selected}`);
  return server;
}

function parseUserId(value: unknown): number {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid userId");
  return id;
}

function ensureAllowed(deps: MiniAppDeps, userId: number): void {
  if (!deps.env.allowedTelegramIds.has(userId)) {
    throw new Error(`Access denied for Telegram userId=${userId}`);
  }
}

function clampInt(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isInteger(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (chunks.length === 0) return {};
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  return JSON.parse(text);
}

function sendJson(res: ServerResponse, status: number, body: Json): void {
  const payload = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(payload);
}

function sendHtml(res: ServerResponse, html: string): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
}

function sendCss(res: ServerResponse, css: string): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/css; charset=utf-8");
  res.end(css);
}

function sendJs(res: ServerResponse, js: string): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "application/javascript; charset=utf-8");
  res.end(js);
}

function sendText(res: ServerResponse, status: number, text: string): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.end(text);
}

function isLoopbackRequest(req: IncomingMessage): boolean {
  const ip = req.socket.remoteAddress || "";
  return ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";
}

function buildSetupConfig(deps: MiniAppDeps): Json {
  const projects = Object.entries(deps.appConfig.projects).map(([key, project]) => ({
    key,
    name: project.name || key,
    path: project.path,
    agent: project.agent
  }));

  return {
    ok: true,
    env: {
      telegramBotToken: deps.env.telegramBotToken,
      allowedTelegramIds: Array.from(deps.env.allowedTelegramIds).join(","),
      miniAppPublicUrl: deps.env.miniAppPublicUrl || "",
      defaultProject: deps.env.defaultProject || "",
      configPath: deps.env.configPath
    },
    projects
  };
}

function saveSetupConfig(deps: MiniAppDeps, body: any): Json {
  const telegramBotToken = String(body.telegramBotToken || "").trim();
  const allowedTelegramIdsRaw = String(body.allowedTelegramIds || "").trim();
  const miniAppPublicUrlRaw = String(body.miniAppPublicUrl || "").trim();
  const defaultProject = String(body.defaultProject || "").trim();
  const projectKey = String(body.projectKey || "").trim();
  const projectName = String(body.projectName || "").trim();
  const projectPath = String(body.projectPath || "").trim();
  const projectAgentRaw = String(body.projectAgent || "claude").trim().toLowerCase();

  if (!telegramBotToken) throw new Error("TELEGRAM_BOT_TOKEN is required");
  const allowedTelegramIds = parseAllowedTelegramIds(allowedTelegramIdsRaw);
  if (!projectKey) throw new Error("projectKey is required");
  if (!projectPath) throw new Error("projectPath is required");
  if (projectAgentRaw !== "claude" && projectAgentRaw !== "codex") {
    throw new Error("projectAgent must be claude or codex");
  }
  if (defaultProject && defaultProject !== projectKey && !deps.appConfig.projects[defaultProject]) {
    throw new Error(`defaultProject does not exist: ${defaultProject}`);
  }
  if (miniAppPublicUrlRaw) {
    validateHttpOrHttpsUrl(miniAppPublicUrlRaw, "miniAppPublicUrl");
  }

  const envUpdates: Record<string, string> = {
    TELEGRAM_BOT_TOKEN: telegramBotToken,
    ALLOWED_TELEGRAM_IDS: allowedTelegramIdsRaw,
    MINI_APP_PUBLIC_URL: miniAppPublicUrlRaw,
    DEFAULT_PROJECT: defaultProject || projectKey
  };
  updateEnvFile(path.resolve(".env"), envUpdates);

  const resolvedConfigPath = path.resolve(deps.env.configPath);
  const rawConfig = fs.readFileSync(resolvedConfigPath, "utf8");
  const configDoc = YAML.parseDocument(rawConfig);
  if (configDoc.errors.length > 0) {
    throw new Error(`Failed to parse config YAML: ${configDoc.errors[0]?.message || "unknown error"}`);
  }

  const projectsNode = configDoc.get("projects", true);
  if (!projectsNode) throw new Error("projects key is missing in config");
  const existingProject = configDoc.getIn(["projects", projectKey], true);
  if (existingProject) {
    configDoc.setIn(["projects", projectKey, "path"], projectPath);
    configDoc.setIn(["projects", projectKey, "agent"], projectAgentRaw);
    if (projectName) {
      configDoc.setIn(["projects", projectKey, "name"], projectName);
    }
  } else {
    configDoc.setIn(["projects", projectKey], {
      name: projectName || projectKey,
      path: projectPath,
      agent: projectAgentRaw
    });
  }

  fs.writeFileSync(resolvedConfigPath, String(configDoc), "utf8");

  deps.env.telegramBotToken = telegramBotToken;
  deps.env.allowedTelegramIds = allowedTelegramIds;
  deps.env.miniAppPublicUrl = miniAppPublicUrlRaw || undefined;
  deps.env.defaultProject = defaultProject || projectKey;

  const existingRuntimeProject = deps.appConfig.projects[projectKey];
  if (existingRuntimeProject) {
    existingRuntimeProject.path = projectPath;
    existingRuntimeProject.agent = projectAgentRaw;
    if (projectName) {
      existingRuntimeProject.name = projectName;
    }
  } else {
    deps.appConfig.projects[projectKey] = {
      name: projectName || projectKey,
      path: projectPath,
      agent: projectAgentRaw
    };
  }

  return {
    ok: true,
    restartRequired: true,
    message: "Saved. Restart bridge to apply TELEGRAM_BOT_TOKEN."
  };
}

function parseAllowedTelegramIds(raw: string): Set<number> {
  const ids = raw
    .split(",")
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isSafeInteger(id) && id > 0);
  if (!ids.length) {
    throw new Error("allowedTelegramIds must contain at least one numeric ID");
  }
  return new Set(ids);
}

function validateHttpOrHttpsUrl(value: string, fieldName: string): void {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${fieldName} must be a valid URL`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${fieldName} must start with http:// or https://`);
  }
}

function updateEnvFile(filePath: string, updates: Record<string, string>): void {
  const text = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
  const lines = text ? text.split(/\r?\n/) : [];
  const keys = Object.keys(updates);

  for (const key of keys) {
    const idx = lines.findIndex((line) => line.trimStart().startsWith(`${key}=`));
    const nextLine = `${key}=${updates[key] ?? ""}`;
    if (idx >= 0) {
      lines[idx] = nextLine;
    } else {
      lines.push(nextLine);
    }
  }

  const output = `${lines.join("\n").replace(/\n*$/, "\n")}`;
  fs.writeFileSync(filePath, output, "utf8");
}

const SETUP_HTML = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Bridge Setup</title>
    <link rel="stylesheet" href="/setup/app.css" />
  </head>
  <body>
    <main class="wrap">
      <section class="card">
        <h1>Agent Bridge Setup</h1>
        <p class="muted">Настройка токена, доверенных Telegram ID, Mini App URL и папки проекта.</p>
        <form id="setupForm" class="form">
          <label>
            <span>TELEGRAM_BOT_TOKEN</span>
            <input id="telegramBotToken" type="text" required />
          </label>
          <label>
            <span>ALLOWED_TELEGRAM_IDS (через запятую)</span>
            <input id="allowedTelegramIds" type="text" placeholder="123456,987654" required />
          </label>
          <label>
            <span>MINI_APP_PUBLIC_URL</span>
            <input id="miniAppPublicUrl" type="url" placeholder="https://example.com/mini-app" />
          </label>
          <label>
            <span>DEFAULT_PROJECT</span>
            <input id="defaultProject" type="text" placeholder="demo" />
          </label>
          <hr />
          <label>
            <span>Project Key</span>
            <input id="projectKey" list="projectKeys" type="text" placeholder="demo" required />
            <datalist id="projectKeys"></datalist>
          </label>
          <label>
            <span>Project Name</span>
            <input id="projectName" type="text" placeholder="Demo project" />
          </label>
          <label>
            <span>Project Path</span>
            <input id="projectPath" type="text" placeholder="/srv/projects/my-repo" required />
          </label>
          <label>
            <span>Project Agent</span>
            <select id="projectAgent">
              <option value="claude">claude</option>
              <option value="codex">codex</option>
            </select>
          </label>
          <button type="submit">Save Config</button>
          <p class="hint">После сохранения перезапусти процесс bridge, чтобы применить новый токен.</p>
          <pre id="result" class="result"></pre>
        </form>
      </section>
    </main>
    <script src="/setup/app.js"></script>
  </body>
</html>
`;

const SETUP_CSS = `:root {
  --bg: #f5f7fa;
  --card: #ffffff;
  --ink: #1d2939;
  --muted: #667085;
  --line: #d0d5dd;
  --accent: #0f766e;
}
* { box-sizing: border-box; }
body {
  margin: 0;
  font-family: ui-sans-serif, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: var(--ink);
  background: radial-gradient(80rem 40rem at 120% -10%, #bae6fd 0, transparent 65%), var(--bg);
}
.wrap {
  min-height: 100vh;
  padding: 24px 12px;
  display: grid;
  place-items: start center;
}
.card {
  width: min(760px, 100%);
  background: var(--card);
  border: 1px solid var(--line);
  border-radius: 18px;
  padding: 20px;
  box-shadow: 0 18px 45px rgba(15, 23, 42, .08);
}
h1 {
  margin: 0 0 6px;
  font-size: clamp(24px, 3vw, 34px);
}
.muted {
  margin: 0 0 16px;
  color: var(--muted);
}
.form {
  display: grid;
  gap: 12px;
}
label {
  display: grid;
  gap: 6px;
}
label span {
  color: #344054;
  font-size: 13px;
  font-weight: 600;
}
input, select, button {
  width: 100%;
  border: 1px solid var(--line);
  border-radius: 10px;
  padding: 10px 12px;
  font: inherit;
}
input:focus, select:focus {
  outline: 2px solid #99f6e4;
  border-color: var(--accent);
}
button {
  background: var(--accent);
  color: #fff;
  border-color: var(--accent);
  font-weight: 700;
  cursor: pointer;
}
hr {
  width: 100%;
  border: none;
  border-top: 1px solid var(--line);
}
.hint {
  margin: 0;
  font-size: 13px;
  color: var(--muted);
}
.result {
  margin: 0;
  border: 1px solid var(--line);
  background: #f8fafc;
  border-radius: 10px;
  padding: 10px;
  min-height: 56px;
  white-space: pre-wrap;
  font-family: ui-monospace, Menlo, Consolas, monospace;
}
`;

const SETUP_JS = `(function () {
  var state = { projects: [] };
  var el = {
    form: document.getElementById("setupForm"),
    telegramBotToken: document.getElementById("telegramBotToken"),
    allowedTelegramIds: document.getElementById("allowedTelegramIds"),
    miniAppPublicUrl: document.getElementById("miniAppPublicUrl"),
    defaultProject: document.getElementById("defaultProject"),
    projectKey: document.getElementById("projectKey"),
    projectName: document.getElementById("projectName"),
    projectPath: document.getElementById("projectPath"),
    projectAgent: document.getElementById("projectAgent"),
    projectKeys: document.getElementById("projectKeys"),
    result: document.getElementById("result")
  };

  function show(text) {
    el.result.textContent = text;
  }

  function byKey(key) {
    return state.projects.find(function (item) { return item.key === key; }) || null;
  }

  function renderProjectOptions() {
    el.projectKeys.innerHTML = "";
    state.projects.forEach(function (project) {
      var option = document.createElement("option");
      option.value = project.key;
      el.projectKeys.appendChild(option);
    });
  }

  function fillProjectFields(project) {
    if (!project) return;
    el.projectName.value = project.name || "";
    el.projectPath.value = project.path || "";
    el.projectAgent.value = project.agent || "claude";
  }

  function bootstrap() {
    fetch("/setup/api/config")
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.ok) throw new Error(data.error || "Bootstrap failed");
        state.projects = data.projects || [];
        el.telegramBotToken.value = data.env.telegramBotToken || "";
        el.allowedTelegramIds.value = data.env.allowedTelegramIds || "";
        el.miniAppPublicUrl.value = data.env.miniAppPublicUrl || "";
        el.defaultProject.value = data.env.defaultProject || "";
        renderProjectOptions();
        var first = byKey(el.defaultProject.value) || state.projects[0] || null;
        if (first) {
          el.projectKey.value = first.key;
          fillProjectFields(first);
        }
        show("Loaded. Edit values and click Save Config.");
      })
      .catch(function (err) {
        show("Bootstrap error: " + String(err.message || err));
      });
  }

  el.projectKey.addEventListener("input", function () {
    var key = String(el.projectKey.value || "").trim();
    var project = byKey(key);
    if (project) fillProjectFields(project);
  });

  el.form.addEventListener("submit", function (event) {
    event.preventDefault();
    var payload = {
      telegramBotToken: String(el.telegramBotToken.value || "").trim(),
      allowedTelegramIds: String(el.allowedTelegramIds.value || "").trim(),
      miniAppPublicUrl: String(el.miniAppPublicUrl.value || "").trim(),
      defaultProject: String(el.defaultProject.value || "").trim(),
      projectKey: String(el.projectKey.value || "").trim(),
      projectName: String(el.projectName.value || "").trim(),
      projectPath: String(el.projectPath.value || "").trim(),
      projectAgent: String(el.projectAgent.value || "claude")
    };
    show("Saving...");
    fetch("/setup/api/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
      .then(function (r) { return r.json(); })
      .then(function (data) {
        if (!data.ok) throw new Error(data.error || "Save failed");
        show("Saved. Restart bridge to apply bot token.\\n" + (data.message || ""));
        bootstrap();
      })
      .catch(function (err) {
        show("Save error: " + String(err.message || err));
      });
  });

  bootstrap();
})();`;

const MINI_APP_HTML = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <title>Agent Bridge Control</title>
    <link rel="preconnect" href="https://fonts.googleapis.com">
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
    <link href="https://fonts.googleapis.com/css2?family=Manrope:wght@500;700;800&family=Space+Grotesk:wght@600;700&display=swap" rel="stylesheet">
    <link rel="stylesheet" href="/mini-app/app.css" />
    <script src="https://telegram.org/js/telegram-web-app.js"></script>
  </head>
  <body>
    <div class="ambient ambient-a"></div>
    <div class="ambient ambient-b"></div>
    <main class="shell">
      <header class="topbar">
        <div>
          <p class="eyebrow">Agent Bridge</p>
          <h1>Remote Control Console</h1>
        </div>
        <button id="refreshBtn" class="ghost">Refresh</button>
      </header>
      <section class="toolbar">
        <label class="field">
          <span>Project</span>
          <select id="projectSelect"></select>
        </label>
        <label class="field">
          <span>Server</span>
          <select id="serverSelect"></select>
        </label>
        <div class="quick-row">
          <button data-action="prepare" class="tile">Prepare Server</button>
          <button data-action="probe" class="tile">Probe</button>
          <button data-action="install-codex" class="tile">Install Codex</button>
          <button data-action="install-claude" class="tile">Install Claude</button>
        </div>
      </section>
      <section class="workspace">
        <article class="panel chat-panel">
          <div class="panel-head">
            <h2>Agent Chat</h2>
            <small id="chatHint">Ready</small>
          </div>
          <div id="chatFeed" class="chat-feed"></div>
          <form id="chatForm" class="composer">
            <textarea id="promptInput" placeholder="Напиши задачу агенту..." rows="3"></textarea>
            <button type="submit">Send Task</button>
          </form>
        </article>
        <aside class="side-stack">
          <section class="panel mission-panel">
            <div class="panel-head">
              <h2>Mission Control</h2>
              <small id="missionHint">Idle</small>
            </div>
            <form id="missionForm" class="mission-form">
              <textarea id="missionGoal" placeholder="Большая цель: от идеи до результата..." rows="3"></textarea>
              <div id="roleList" class="role-list"></div>
              <button type="submit">Start Mission</button>
            </form>
            <div class="mission-actions">
              <button id="stopMissionBtn" type="button" class="danger">Stop Latest</button>
              <button id="copyMissionCmdBtn" type="button" class="ghost small">Copy Command</button>
            </div>
            <div id="missionsFeed" class="missions-feed"></div>
          </section>
          <section class="panel tasks-panel">
            <div class="panel-head">
              <h2>Recent Tasks</h2>
            </div>
            <div id="tasksFeed" class="tasks-feed"></div>
          </section>
        </aside>
      </section>
      <section class="panel diagnostics-panel">
        <div class="panel-head">
          <h2>Diagnostics</h2>
        </div>
        <pre id="diag" class="diag"></pre>
      </section>
    </main>
    <script src="/mini-app/app.js"></script>
  </body>
</html>
`;

const MINI_APP_CSS = `:root {
  --bg: #081019;
  --bg-soft: #0f1c2b;
  --ink: #e8f0f8;
  --muted: #97a9bc;
  --card: #111d2b;
  --line: #21364c;
  --accent: #37d0a6;
  --accent-2: #ffc857;
}
* { box-sizing: border-box; }
html, body { margin: 0; min-height: 100%; }
body {
  font-family: "Manrope", sans-serif;
  background: radial-gradient(1200px 700px at 15% -5%, #123257 0%, transparent 60%), var(--bg);
  color: var(--ink);
}
.ambient {
  position: fixed;
  width: 42vmax;
  height: 42vmax;
  border-radius: 50%;
  filter: blur(90px);
  opacity: .28;
  pointer-events: none;
}
.ambient-a { right: -10vmax; top: -16vmax; background: #2ab9ff; animation: drift 18s ease-in-out infinite; }
.ambient-b { left: -16vmax; bottom: -18vmax; background: #0dd67e; animation: drift 22s ease-in-out infinite reverse; }
@keyframes drift { 0%,100% { transform: translateY(0) scale(1); } 50% { transform: translateY(22px) scale(1.07);} }
.shell {
  position: relative;
  max-width: 1220px;
  margin: 0 auto;
  padding: 20px 16px 24px;
  display: grid;
  gap: 14px;
}
.topbar {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}
.eyebrow {
  margin: 0 0 4px;
  font-size: 11px;
  text-transform: uppercase;
  letter-spacing: .14em;
  color: var(--accent);
}
h1 {
  margin: 0;
  font-family: "Space Grotesk", sans-serif;
  font-size: clamp(24px, 4vw, 38px);
  letter-spacing: -.02em;
}
h2 {
  margin: 0;
  font-family: "Space Grotesk", sans-serif;
  letter-spacing: -.01em;
}
.ghost {
  border: 1px solid var(--line);
  background: rgba(20, 35, 52, .7);
  color: var(--ink);
  border-radius: 12px;
  padding: 10px 14px;
  font-weight: 700;
}
.toolbar, .panel {
  border: 1px solid var(--line);
  background: linear-gradient(180deg, rgba(17,29,43,.92), rgba(11,20,31,.92));
  border-radius: 20px;
  backdrop-filter: blur(8px);
}
.toolbar {
  padding: 14px;
  display: grid;
  gap: 12px;
}
.field {
  display: grid;
  gap: 6px;
}
.field span {
  font-size: 12px;
  text-transform: uppercase;
  letter-spacing: .08em;
  color: var(--muted);
}
select, textarea {
  width: 100%;
  border: 1px solid #2a415a;
  background: rgba(9, 17, 27, .9);
  color: var(--ink);
  border-radius: 12px;
  padding: 10px 12px;
  font: inherit;
}
.quick-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.tile {
  border: 1px solid #2c4c6d;
  background: linear-gradient(135deg, rgba(26, 60, 95, .65), rgba(13, 35, 53, .65));
  color: var(--ink);
  border-radius: 14px;
  padding: 12px 10px;
  font-weight: 800;
}
.workspace {
  display: grid;
  gap: 14px;
}
.side-stack {
  display: grid;
  gap: 14px;
  align-content: start;
}
.panel {
  padding: 12px;
}
.panel-head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin-bottom: 8px;
}
.panel-head small {
  color: var(--muted);
}
.chat-feed {
  min-height: 240px;
  max-height: 48vh;
  overflow: auto;
  display: grid;
  gap: 8px;
  padding-right: 4px;
}
.bubble {
  border-radius: 12px;
  padding: 10px 11px;
  white-space: pre-wrap;
  line-height: 1.35;
}
.bubble.user {
  background: linear-gradient(135deg, rgba(55,208,166,.24), rgba(10,79,93,.5));
  border: 1px solid rgba(55,208,166,.42);
}
.bubble.system {
  background: rgba(255,200,87,.15);
  border: 1px solid rgba(255,200,87,.38);
}
.bubble.agent {
  background: rgba(118,170,255,.14);
  border: 1px solid rgba(118,170,255,.38);
}
.composer {
  display: grid;
  gap: 8px;
  margin-top: 10px;
}
.composer button, .mission-form button {
  border: none;
  background: linear-gradient(95deg, var(--accent), #1ea6a2);
  color: #06201d;
  border-radius: 12px;
  padding: 11px;
  font-weight: 800;
}
.mission-form {
  display: grid;
  gap: 9px;
}
.role-list {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}
.role-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid #2a425f;
  background: rgba(8, 18, 29, .82);
  border-radius: 999px;
  padding: 6px 9px;
  font-size: 12px;
  color: var(--muted);
}
.role-pill input {
  accent-color: var(--accent);
}
.mission-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  margin: 9px 0;
}
.danger, .small {
  border: 1px solid #2a425f;
  border-radius: 12px;
  padding: 9px 10px;
  font-weight: 800;
}
.danger {
  color: #ffd7d7;
  background: rgba(183, 54, 54, .22);
}
.small {
  color: var(--ink);
  background: rgba(20, 35, 52, .7);
}
.tasks-feed {
  display: grid;
  gap: 8px;
  max-height: 58vh;
  overflow: auto;
}
.missions-feed {
  display: grid;
  gap: 8px;
  max-height: 38vh;
  overflow: auto;
}
.task-card {
  border: 1px solid #2a425f;
  border-radius: 12px;
  padding: 10px;
  background: rgba(11, 22, 34, .85);
}
.mission-card {
  border: 1px solid #315274;
  border-radius: 12px;
  padding: 10px;
  background: rgba(8, 22, 35, .92);
}
.mission-card strong {
  display: block;
  margin-bottom: 4px;
}
.mission-card .roles {
  color: var(--muted);
  font-size: 12px;
  margin-top: 6px;
}
.task-meta {
  display: flex;
  justify-content: space-between;
  color: var(--muted);
  font-size: 12px;
  margin-bottom: 6px;
}
.diag {
  margin: 0;
  max-height: 180px;
  overflow: auto;
  background: rgba(8, 15, 23, .95);
  border: 1px solid #213346;
  border-radius: 12px;
  padding: 10px;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
}
@media (min-width: 990px) {
  .workspace { grid-template-columns: 1.5fr 1fr; }
  .quick-row { grid-template-columns: repeat(4, minmax(0, 1fr)); }
}
`;

const MINI_APP_JS = `(function () {
  var tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;
  if (tg) {
    tg.ready();
    tg.expand();
  }

  var state = {
    userId: null,
    selectedProject: null,
    selectedServerId: null,
    tasks: [],
    missions: [],
    projects: [],
    servers: []
  };

  var el = {
    projectSelect: document.getElementById("projectSelect"),
    serverSelect: document.getElementById("serverSelect"),
    refreshBtn: document.getElementById("refreshBtn"),
    chatFeed: document.getElementById("chatFeed"),
    tasksFeed: document.getElementById("tasksFeed"),
    missionsFeed: document.getElementById("missionsFeed"),
    chatForm: document.getElementById("chatForm"),
    promptInput: document.getElementById("promptInput"),
    missionForm: document.getElementById("missionForm"),
    missionGoal: document.getElementById("missionGoal"),
    roleList: document.getElementById("roleList"),
    missionHint: document.getElementById("missionHint"),
    stopMissionBtn: document.getElementById("stopMissionBtn"),
    copyMissionCmdBtn: document.getElementById("copyMissionCmdBtn"),
    diag: document.getElementById("diag"),
    chatHint: document.getElementById("chatHint")
  };

  var userIdFromTelegram = tg && tg.initDataUnsafe && tg.initDataUnsafe.user ? Number(tg.initDataUnsafe.user.id) : 0;
  var userIdFromQuery = Number(new URLSearchParams(window.location.search).get("userId") || 0);
  state.userId = userIdFromTelegram || userIdFromQuery || 0;
  if (!state.userId) {
    writeDiag("No Telegram user id. Open this page from Telegram menu button.");
  }

  function writeDiag(text) {
    var line = "[" + new Date().toLocaleTimeString() + "] " + text;
    el.diag.textContent = line + "\\n" + el.diag.textContent;
  }

  function api(path, options) {
    var cfg = options || {};
    var method = cfg.method || "GET";
    var headers = { "Content-Type": "application/json" };
    var body = null;
    if (method !== "GET") {
      var payload = Object.assign({}, cfg.body || {}, { userId: state.userId });
      body = JSON.stringify(payload);
    }
    var finalPath = path;
    if (method === "GET") {
      var q = path.indexOf("?") >= 0 ? "&" : "?";
      finalPath = path + q + "userId=" + encodeURIComponent(String(state.userId));
    }
    return fetch(finalPath, { method: method, headers: headers, body: body })
      .then(function (r) { return r.json(); })
      .then(function (json) {
        if (!json.ok) {
          throw new Error(json.error || "Request failed");
        }
        return json;
      });
  }

  function bubble(role, text) {
    var div = document.createElement("div");
    div.className = "bubble " + role;
    div.textContent = text;
    el.chatFeed.appendChild(div);
    el.chatFeed.scrollTop = el.chatFeed.scrollHeight;
  }

  function renderSelects() {
    el.projectSelect.innerHTML = "";
    state.projects.forEach(function (item) {
      var opt = document.createElement("option");
      opt.value = item.key;
      opt.textContent = item.name + " (" + item.agent + ")";
      if (item.key === state.selectedProject) opt.selected = true;
      el.projectSelect.appendChild(opt);
    });

    el.serverSelect.innerHTML = "";
    var empty = document.createElement("option");
    empty.value = "";
    empty.textContent = "No server selected";
    el.serverSelect.appendChild(empty);
    state.servers.forEach(function (item) {
      var opt = document.createElement("option");
      opt.value = item.id;
      opt.textContent = item.name + " - " + item.username + "@" + item.host + ":" + item.port;
      if (item.id === state.selectedServerId) opt.selected = true;
      el.serverSelect.appendChild(opt);
    });
  }

  function selectedProject() {
    return state.projects.find(function (item) { return item.key === state.selectedProject; }) || state.projects[0] || null;
  }

  function renderRoles() {
    var project = selectedProject();
    var roles = project && project.roles ? project.roles : [];
    var defaults = project && project.defaultRoles && project.defaultRoles.length ? project.defaultRoles : roles.map(function (role) { return role.key; });
    el.roleList.innerHTML = "";
    roles.forEach(function (role) {
      var label = document.createElement("label");
      label.className = "role-pill";
      var input = document.createElement("input");
      input.type = "checkbox";
      input.value = role.key;
      input.checked = defaults.indexOf(role.key) >= 0;
      var span = document.createElement("span");
      span.textContent = role.key + (role.canModify ? " +" : "");
      label.title = role.name + (role.canModify ? " — can modify files" : " — planning/read-only");
      label.appendChild(input);
      label.appendChild(span);
      el.roleList.appendChild(label);
    });
  }

  function renderTasks() {
    el.tasksFeed.innerHTML = "";
    state.tasks.forEach(function (task) {
      var card = document.createElement("div");
      card.className = "task-card";
      var meta = document.createElement("div");
      meta.className = "task-meta";
      meta.innerHTML = "<span>" + task.id + "</span><span>" + task.status + "</span>";
      var body = document.createElement("div");
      body.textContent = task.prompt;
      card.appendChild(meta);
      card.appendChild(body);
      if (task.lastSummary) {
        var sum = document.createElement("small");
        sum.style.color = "#97a9bc";
        sum.textContent = task.lastSummary;
        card.appendChild(sum);
      }
      el.tasksFeed.appendChild(card);
    });
  }

  function renderMissions() {
    el.missionsFeed.innerHTML = "";
    var active = state.missions.find(function (m) { return m.status === "running"; });
    el.missionHint.textContent = active ? ("Running " + active.id) : "Idle";
    state.missions.forEach(function (mission) {
      var card = document.createElement("div");
      card.className = "mission-card";
      var title = document.createElement("strong");
      title.textContent = mission.id + " · " + mission.status;
      var goal = document.createElement("div");
      goal.textContent = mission.goal;
      var roles = document.createElement("div");
      roles.className = "roles";
      roles.textContent = "roles: " + mission.roles.join(", ") + " · tasks: " + mission.taskIds.length;
      card.appendChild(title);
      card.appendChild(goal);
      card.appendChild(roles);
      if (mission.error) {
        var err = document.createElement("div");
        err.className = "roles";
        err.textContent = mission.error;
        card.appendChild(err);
      }
      el.missionsFeed.appendChild(card);
    });
  }

  function syncBootstrap() {
    return api("/mini-app/api/bootstrap").then(function (data) {
      state.projects = data.projects || [];
      state.servers = data.servers || [];
      state.tasks = data.tasks || [];
      state.missions = data.missions || [];
      state.selectedProject = data.selectedProject || null;
      state.selectedServerId = data.selectedServerId || "";
      renderSelects();
      renderRoles();
      renderTasks();
      renderMissions();
      if (!state.tasks.length) {
        bubble("system", "Готов к работе. Напиши задачу и отправь.");
      }
    }).catch(function (err) {
      writeDiag(String(err.message || err));
      bubble("system", "Ошибка bootstrap: " + String(err.message || err));
    });
  }

  function refreshTasks() {
    return api("/mini-app/api/tasks?limit=20").then(function (data) {
      state.tasks = data.tasks || [];
      renderTasks();
      var active = state.tasks.find(function (t) { return t.status === "running"; });
      el.chatHint.textContent = active ? ("Running " + active.id) : "Idle";
    }).catch(function (err) {
      writeDiag("Tasks refresh failed: " + String(err.message || err));
    });
  }

  function refreshMissions() {
    return api("/mini-app/api/missions?limit=20").then(function (data) {
      state.missions = data.missions || [];
      renderMissions();
    }).catch(function (err) {
      writeDiag("Missions refresh failed: " + String(err.message || err));
    });
  }

  el.projectSelect.addEventListener("change", function () {
    var key = el.projectSelect.value;
    api("/mini-app/api/project/select", { method: "POST", body: { projectKey: key } })
      .then(function () {
        state.selectedProject = key;
        renderRoles();
        writeDiag("Project selected: " + key);
      })
      .catch(function (err) {
        writeDiag(String(err.message || err));
      });
  });

  el.serverSelect.addEventListener("change", function () {
    var serverId = el.serverSelect.value;
    api("/mini-app/api/server/select", { method: "POST", body: { serverId: serverId } })
      .then(function () {
        state.selectedServerId = serverId;
        writeDiag("Server selected: " + serverId);
      })
      .catch(function (err) {
        writeDiag(String(err.message || err));
      });
  });

  document.querySelectorAll(".tile").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var action = btn.getAttribute("data-action");
      var map = {
        "prepare": { path: "/mini-app/api/server/prepare", body: {} },
        "probe": { path: "/mini-app/api/server/probe", body: {} },
        "install-codex": { path: "/mini-app/api/server/install", body: { agent: "codex" } },
        "install-claude": { path: "/mini-app/api/server/install", body: { agent: "claude" } }
      };
      var cfg = map[action];
      if (!cfg) return;
      writeDiag("Action: " + action);
      api(cfg.path, { method: "POST", body: cfg.body })
        .then(function (result) {
          var text = JSON.stringify(result.result || result, null, 2);
          bubble("system", action + " completed");
          writeDiag(text.slice(0, 400));
          if (action === "probe") {
            bubble("agent", text);
          }
        })
        .catch(function (err) {
          bubble("system", action + " failed: " + String(err.message || err));
          writeDiag(String(err.message || err));
        });
    });
  });

  el.chatForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var prompt = String(el.promptInput.value || "").trim();
    if (!prompt) return;
    bubble("user", prompt);
    el.promptInput.value = "";
    api("/mini-app/api/chat", { method: "POST", body: { prompt: prompt } })
      .then(function (data) {
        bubble("system", "Task queued: " + data.task.id);
        refreshTasks();
      })
      .catch(function (err) {
        bubble("system", "Send failed: " + String(err.message || err));
      });
  });

  el.missionForm.addEventListener("submit", function (event) {
    event.preventDefault();
    var goal = String(el.missionGoal.value || "").trim();
    if (!goal) return;
    var roles = Array.prototype.slice.call(el.roleList.querySelectorAll("input[type=checkbox]:checked"))
      .map(function (input) { return input.value; });
    bubble("user", "Mission: " + goal + "\\nroles=" + roles.join(","));
    el.missionGoal.value = "";
    api("/mini-app/api/mission/start", { method: "POST", body: { goal: goal, roles: roles } })
      .then(function (data) {
        bubble("system", "Mission started: " + data.mission.id);
        return syncBootstrap();
      })
      .catch(function (err) {
        bubble("system", "Mission failed: " + String(err.message || err));
      });
  });

  el.stopMissionBtn.addEventListener("click", function () {
    var latest = state.missions[0];
    if (!latest) {
      bubble("system", "No mission to stop.");
      return;
    }
    api("/mini-app/api/mission/stop", { method: "POST", body: { missionId: latest.id } })
      .then(function (data) {
        bubble("system", "Mission stopped: " + data.mission.id + " (" + data.stopped + " process)");
        return refreshMissions();
      })
      .catch(function (err) {
        bubble("system", "Stop failed: " + String(err.message || err));
      });
  });

  el.copyMissionCmdBtn.addEventListener("click", function () {
    var goal = String(el.missionGoal.value || "").trim() || "описание цели";
    var roles = Array.prototype.slice.call(el.roleList.querySelectorAll("input[type=checkbox]:checked"))
      .map(function (input) { return input.value; });
    var cmd = "/mission roles=" + roles.join(",") + " " + goal;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(cmd).then(function () {
        bubble("system", "Command copied:\\n" + cmd);
      }).catch(function () {
        bubble("system", cmd);
      });
    } else {
      bubble("system", cmd);
    }
  });

  el.refreshBtn.addEventListener("click", function () {
    syncBootstrap().then(refreshTasks).then(refreshMissions);
  });

  syncBootstrap().then(refreshTasks).then(refreshMissions);
  setInterval(refreshTasks, 4500);
  setInterval(refreshMissions, 5500);
})();`;
