import fs from "node:fs";
import { loadAppConfig, loadEnv } from "./config.js";
import { commandExists, runShell } from "./shell.js";

async function main() {
  const env = loadEnv();
  const config = loadAppConfig(env.configPath);

  console.log("Agent Telegram Bridge doctor\n");
  console.log(`Config: ${env.configPath}`);
  console.log(`Data dir: ${env.dataDir}`);
  console.log(`Allowed Telegram IDs: ${[...env.allowedTelegramIds].join(", ")}`);
  console.log("");

  for (const [key, project] of Object.entries(config.projects)) {
    console.log(`Project: ${key}`);
    console.log(`  path: ${project.path}`);
    console.log(`  exists: ${fs.existsSync(project.path) ? "yes" : "no"}`);
    console.log(`  agent: ${project.agent}`);
    const agentCmd = project.agents?.[project.agent]?.command || project.agent;
    console.log(`  command ${agentCmd}: ${(await commandExists(agentCmd)) ? "found" : "NOT FOUND"}`);
    if (fs.existsSync(project.path)) {
      const git = await runShell("git rev-parse --is-inside-work-tree", project.path, 10_000);
      console.log(`  git repo: ${git.code === 0 ? "yes" : "no"}`);
    }
    console.log("");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
