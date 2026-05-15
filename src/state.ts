import fs from "node:fs";
import path from "node:path";
import type { MissionRecord, PersistentState, ServerProfile, TaskRecord } from "./types.js";

const defaultState: PersistentState = {
  selectedProjectByUser: {},
  selectedServerByUser: {},
  servers: [],
  tasks: [],
  missions: []
};

export class StateStore {
  private readonly stateFile: string;
  private state: PersistentState;

  constructor(dataDir: string) {
    fs.mkdirSync(dataDir, { recursive: true });
    this.stateFile = path.join(dataDir, "state.json");
    this.state = this.load();
  }

  get snapshot(): PersistentState {
    return structuredClone(this.state);
  }

  getSelectedProject(userId: number): string | undefined {
    return this.state.selectedProjectByUser[String(userId)];
  }

  setSelectedProject(userId: number, projectKey: string): void {
    this.state.selectedProjectByUser[String(userId)] = projectKey;
    this.save();
  }

  getSelectedServer(userId: number): string | undefined {
    return this.state.selectedServerByUser[String(userId)];
  }

  setSelectedServer(userId: number, serverId: string): void {
    this.state.selectedServerByUser[String(userId)] = serverId;
    this.save();
  }

  listServers(userId: number): ServerProfile[] {
    return structuredClone(this.state.servers.filter((server) => server.ownerUserId === userId));
  }

  getServer(userId: number, serverId: string): ServerProfile | undefined {
    const server = this.state.servers.find((item) => item.id === serverId && item.ownerUserId === userId);
    return server ? structuredClone(server) : undefined;
  }

  upsertServer(server: ServerProfile): void {
    const idx = this.state.servers.findIndex((item) => item.id === server.id && item.ownerUserId === server.ownerUserId);
    if (idx >= 0) {
      this.state.servers[idx] = server;
    } else {
      this.state.servers.unshift(server);
    }
    this.state.servers = this.state.servers.slice(0, 100);
    this.save();
  }

  addTask(task: TaskRecord): void {
    this.state.tasks.unshift(task);
    this.state.tasks = this.state.tasks.slice(0, 100);
    this.save();
  }

  updateTask(taskId: string, patch: Partial<TaskRecord>): TaskRecord | undefined {
    const task = this.state.tasks.find((t) => t.id === taskId);
    if (!task) return undefined;
    Object.assign(task, patch);
    this.save();
    return structuredClone(task);
  }

  getTask(taskId: string): TaskRecord | undefined {
    const task = this.state.tasks.find((t) => t.id === taskId);
    return task ? structuredClone(task) : undefined;
  }

  getLastTask(projectKey?: string): TaskRecord | undefined {
    const task = this.state.tasks.find((t) => !projectKey || t.projectKey === projectKey);
    return task ? structuredClone(task) : undefined;
  }

  listTasks(limit = 10): TaskRecord[] {
    return structuredClone(this.state.tasks.slice(0, limit));
  }

  addMission(mission: MissionRecord): void {
    this.state.missions.unshift(mission);
    this.state.missions = this.state.missions.slice(0, 50);
    this.save();
  }

  updateMission(missionId: string, patch: Partial<MissionRecord>): MissionRecord | undefined {
    const mission = this.state.missions.find((item) => item.id === missionId);
    if (!mission) return undefined;
    Object.assign(mission, patch);
    this.save();
    return structuredClone(mission);
  }

  getMission(missionId: string): MissionRecord | undefined {
    const mission = this.state.missions.find((item) => item.id === missionId);
    return mission ? structuredClone(mission) : undefined;
  }

  getLastMission(projectKey?: string): MissionRecord | undefined {
    const mission = this.state.missions.find((item) => !projectKey || item.projectKey === projectKey);
    return mission ? structuredClone(mission) : undefined;
  }

  listMissions(limit = 10): MissionRecord[] {
    return structuredClone(this.state.missions.slice(0, limit));
  }

  private load(): PersistentState {
    if (!fs.existsSync(this.stateFile)) return structuredClone(defaultState);
    try {
      const raw = fs.readFileSync(this.stateFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<PersistentState>;
      return {
        selectedProjectByUser: parsed.selectedProjectByUser ?? {},
        selectedServerByUser: parsed.selectedServerByUser ?? {},
        servers: parsed.servers ?? [],
        tasks: parsed.tasks ?? [],
        missions: parsed.missions ?? []
      };
    } catch {
      return structuredClone(defaultState);
    }
  }

  private save(): void {
    fs.writeFileSync(this.stateFile, JSON.stringify(this.state, null, 2));
  }
}
