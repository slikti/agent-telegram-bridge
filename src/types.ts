export type AgentKind = "claude" | "codex";
export type SshAuthType = "key" | "password";

export interface AgentCommandConfig {
  command: string;
  args: string[];
}

export interface AgentRoleConfig {
  name?: string;
  agent?: AgentKind;
  prompt?: string;
  canModify?: boolean;
}

export interface ProjectConfig {
  name?: string;
  path: string;
  agent: AgentKind;
  checks?: string[];
  deploy?: {
    enabled?: boolean;
    command?: string;
    url?: string;
  };
  preview?: {
    url?: string;
  };
  git?: {
    autoCommit?: boolean;
    branchPrefix?: string;
  };
  agents?: Partial<Record<AgentKind, AgentCommandConfig>>;
  roles?: Record<string, AgentRoleConfig>;
  mission?: {
    defaultRoles?: string[];
    maxParallel?: number;
    useWorktrees?: boolean;
  };
}

export interface AppConfig {
  projects: Record<string, ProjectConfig>;
}

export interface EnvConfig {
  telegramBotToken: string;
  allowedTelegramIds: Set<number>;
  defaultProject?: string;
  configPath: string;
  dataDir: string;
  taskTimeoutMinutes: number;
  streamProgressSeconds: number;
  maxTelegramMessageChars: number;
  textMessagesCreateTasks: boolean;
  miniAppPublicUrl?: string;
  miniAppBindHost: string;
  miniAppPort: number;
}

export type TaskStatus = "queued" | "running" | "success" | "failed" | "cancelled";

export interface TaskRecord {
  id: string;
  projectKey: string;
  missionId?: string;
  role?: string;
  lane?: string;
  workspacePath?: string;
  patchFile?: string;
  userId: number;
  username?: string;
  prompt: string;
  status: TaskStatus;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number | null;
  beforeCommit?: string | null;
  afterCommit?: string | null;
  logFile: string;
  summaryFile: string;
  lastSummary?: string;
  error?: string;
}

export type MissionStatus = "running" | "success" | "failed" | "cancelled";

export interface MissionRecord {
  id: string;
  projectKey: string;
  userId: number;
  username?: string;
  goal: string;
  status: MissionStatus;
  roles: string[];
  taskIds: string[];
  startedAt: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
}

export interface PersistentState {
  selectedProjectByUser: Record<string, string>;
  selectedServerByUser: Record<string, string>;
  servers: ServerProfile[];
  tasks: TaskRecord[];
  missions: MissionRecord[];
}

export interface ServerProfile {
  id: string;
  ownerUserId: number;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: SshAuthType;
  password?: string;
  createdAt: string;
  updatedAt: string;
}
