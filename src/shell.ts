import { spawn } from "node:child_process";
import fs from "node:fs";

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export function runShell(command: string, cwd: string, timeoutMs = 120_000): Promise<ExecResult> {
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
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
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: 1, stdout, stderr: String(err) });
    });
  });
}

export function commandExists(command: string): Promise<boolean> {
  return runShell(`command -v ${shellQuote(command)}`, process.cwd(), 10_000).then((r) => r.code === 0);
}

export function appendLog(file: string, text: string): void {
  fs.appendFileSync(file, text);
}

export function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'"'"'`)}'`;
}
