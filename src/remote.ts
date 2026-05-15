import { spawn } from "node:child_process";
import type { AgentKind, ServerProfile } from "./types.js";
import { commandExists, shellQuote, type ExecResult } from "./shell.js";

const SSH_CONNECT_TIMEOUT_SECONDS = 15;

export interface ServerProbeResult {
  raw: ExecResult;
  sshOk: boolean;
  hasNode: boolean;
  hasNpm: boolean;
  hasTmux: boolean;
  hasCodex: boolean;
  hasClaude: boolean;
}

export async function runSshCommand(server: ServerProfile, command: string, timeoutMs = 120_000): Promise<ExecResult> {
  const sshArgs: string[] = [
    "-o",
    "StrictHostKeyChecking=accept-new",
    "-o",
    `ConnectTimeout=${SSH_CONNECT_TIMEOUT_SECONDS}`,
    "-p",
    String(server.port),
    `${server.username}@${server.host}`,
    command
  ];

  if (server.authType === "password") {
    const hasSshpass = await commandExists("sshpass");
    if (!hasSshpass) {
      return {
        code: 1,
        stdout: "",
        stderr: [
          "Для password-авторизации нужен sshpass на сервере, где запущен Telegram bridge.",
          "",
          "Установи:",
          "macOS (Homebrew): brew install sshpass",
          "Ubuntu/Debian: sudo apt update && sudo apt install -y sshpass",
          "",
          "Либо создай сервер заново с auth=key (рекомендуется)."
        ].join("\n")
      };
    }
    const args = ["-p", server.password ?? "", "ssh", ...sshArgs];
    return await runSpawn("sshpass", args, timeoutMs);
  }

  return await runSpawn("ssh", sshArgs, timeoutMs);
}

export async function probeServer(server: ServerProfile): Promise<ServerProbeResult> {
  const probeCommand = [
    "echo __PROBE_START__",
    "if command -v node >/dev/null 2>&1; then echo NODE=1; else echo NODE=0; fi",
    "if command -v npm >/dev/null 2>&1; then echo NPM=1; else echo NPM=0; fi",
    "if command -v tmux >/dev/null 2>&1; then echo TMUX=1; else echo TMUX=0; fi",
    "if command -v codex >/dev/null 2>&1; then echo CODEX=1; else echo CODEX=0; fi",
    "if command -v claude >/dev/null 2>&1; then echo CLAUDE=1; else echo CLAUDE=0; fi",
    "echo __PROBE_END__"
  ].join("; ");

  const raw = await runSshCommand(server, probeCommand);
  const flags = parseProbeFlags(raw.stdout);
  const sshOk = raw.code === 0 && raw.stdout.includes("__PROBE_END__");

  return {
    raw,
    sshOk,
    hasNode: flags.NODE === "1",
    hasNpm: flags.NPM === "1",
    hasTmux: flags.TMUX === "1",
    hasCodex: flags.CODEX === "1",
    hasClaude: flags.CLAUDE === "1"
  };
}

export async function prepareServerEnvironment(server: ServerProfile): Promise<ExecResult> {
  const linuxCmd = [
    "set -e",
    "if command -v apt-get >/dev/null 2>&1; then",
    "  export DEBIAN_FRONTEND=noninteractive",
    "  apt-get update -y",
    "  apt-get install -y curl git tmux openssh-client nodejs npm",
    "elif command -v dnf >/dev/null 2>&1; then",
    "  dnf install -y curl git tmux openssh-clients nodejs npm",
    "elif command -v yum >/dev/null 2>&1; then",
    "  yum install -y curl git tmux openssh-clients nodejs npm",
    "elif command -v apk >/dev/null 2>&1; then",
    "  apk add --no-cache curl git tmux openssh-client nodejs npm",
    "elif command -v pacman >/dev/null 2>&1; then",
    "  pacman -Sy --noconfirm curl git tmux openssh nodejs npm",
    "else",
    "  echo unsupported_package_manager",
    "  exit 14",
    "fi",
    "node -v || true",
    "npm -v || true",
    "tmux -V || true"
  ].join("\n");
  return await runSshCommand(server, linuxCmd, 20 * 60_000);
}

export async function installAgentOnServer(server: ServerProfile, agent: AgentKind): Promise<ExecResult> {
  const npmInstallPackage = agent === "codex" ? "@openai/codex" : "@anthropic-ai/claude-code";
  const command = [
    "set -e",
    "if ! command -v npm >/dev/null 2>&1; then",
    "  echo 'npm_not_found'",
    "  exit 12",
    "fi",
    `npm i -g ${npmInstallPackage}`,
    `${agent === "codex" ? "codex --version" : "claude --version"} || true`
  ].join("\n");

  return await runSshCommand(server, command, 10 * 60_000);
}

export async function saveApiKeyOnServer(server: ServerProfile, agent: AgentKind, apiKey: string): Promise<ExecResult> {
  const keyName = agent === "codex" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY";
  const value = shellQuote(apiKey);
  const command = [
    "set -e",
    `KEY_NAME=${shellQuote(keyName)}`,
    `KEY_VALUE=${value}`,
    "for file in \"$HOME/.profile\" \"$HOME/.bashrc\" \"$HOME/.zshrc\"; do",
    "  touch \"$file\"",
    "  printf '\\nexport %s=%s\\n' \"$KEY_NAME\" \"$KEY_VALUE\" >> \"$file\"",
    "done",
    "printf '%s=%s\\n' \"$KEY_NAME\" \"$KEY_VALUE\" > \"$HOME/.agent-bridge-secrets\"",
    "chmod 600 \"$HOME/.agent-bridge-secrets\"",
    "echo key_saved"
  ].join("; ");

  return await runSshCommand(server, command, 120_000);
}

function parseProbeFlags(stdout: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of stdout.split(/\r?\n/)) {
    const match = line.match(/^([A-Z_]+)=(\d+)$/);
    if (!match) continue;
    out[match[1]] = match[2];
  }
  return out;
}

function runSpawn(command: string, args: string[], timeoutMs: number): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 5_000).unref();
    }, timeoutMs);

    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(err) });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}
