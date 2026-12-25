import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const DEFAULT_WORKER_URL = "https://enforcer-bob-worker.mhmdmor97.workers.dev";
const LEGACY_WINDOWS_WORKER_DIR = "c:\\Users\\PC\\Projects\\enforcer-bob-worker";
const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export interface EvolutionStageInfo {
  stage: 1 | 2 | 3 | 4;
  title: string;
  calibration: string;
}

export interface TakeoverState {
  paused: boolean;
  pausedBy: string | null;
  pausedUntil: string | null;
}

export interface WorkerStatusResponse {
  ok: true;
  worker: string;
  model: string;
  stage: EvolutionStageInfo;
  totalInteractions: number;
  lastUpdated: string;
  lastMorningGreeting: string;
  takeover: TakeoverState;
}

export interface BobMemoryResponse {
  ok: true;
  stage: EvolutionStageInfo;
  memory: {
    totalInteractions: number;
    lastUpdated: string;
    lastMorningGreeting: string;
    takeover: TakeoverState;
    watermarks: Record<
      string,
      {
        channelId: string;
        channelName: string;
        lastHandledMessageId: string | null;
        lastChecked: string;
      }
    >;
    quirks: string[];
    lore: Array<{ title: string; detail: string }>;
    impressions: Array<{
      userId: string;
      username: string;
      note: string;
      updatedAt: string;
    }>;
    recentLog: Array<{
      date: string;
      channelName: string;
      summary: string;
    }>;
  };
}

export interface MemoryUpdateInput {
  type: "quirk" | "lore" | "impression";
  key: string;
  value: string;
  username?: string;
}

export interface WatermarkSyncInput {
  channelId: string;
  channelName: string;
  lastHandledMessageId: string | null;
}

export interface ComposeRequestInput {
  prompt: string;
  channelId?: string;
  channelName?: string;
  replyToMessageId?: string;
  send?: boolean;
  incrementInteraction?: boolean;
}

export interface ComposeResponse {
  ok: true;
  content: string;
  logSummary: string;
  memoryUpdate: MemoryUpdateInput | null;
  stage: 1 | 2 | 3 | 4;
  stageTitle: string;
  totalInteractions: number;
  model: string;
  sent: {
    id: string;
    channelId: string;
    content: string;
  } | null;
}

export interface SyncRequestInput {
  channelId?: string;
  channelName?: string;
  lastHandledMessageId?: string;
  interactionsDelta?: number;
  logSummary?: string;
  memoryUpdate?: MemoryUpdateInput | null;
}

export interface TriggersDeployResult {
  ok: boolean;
  mode: "paused" | "default";
  output: string;
}

function resolveWorkerDir(): string {
  const explicit = process.env.BOB_WORKER_DIR?.trim();
  if (explicit) {
    return explicit;
  }

  const repoWorkerDir = path.join(REPO_ROOT, "worker");
  const cfBinName = process.platform === "win32" ? "cf.cmd" : "cf";
  const repoCfBin = path.join(repoWorkerDir, "node_modules", ".bin", cfBinName);

  if (fs.existsSync(repoCfBin) || process.platform !== "win32") {
    return repoWorkerDir;
  }

  const legacyCfBin = path.join(
    LEGACY_WINDOWS_WORKER_DIR,
    "node_modules",
    ".bin",
    "cf.cmd",
  );
  if (fs.existsSync(legacyCfBin)) {
    return LEGACY_WINDOWS_WORKER_DIR;
  }

  return repoWorkerDir;
}

function getWorkerConfig(): { baseUrl: string; adminToken: string; workerDir: string } {
  const baseUrl = (process.env.BOB_WORKER_URL || DEFAULT_WORKER_URL).replace(/\/+$/, "");
  const adminToken = process.env.BOB_WORKER_ADMIN_TOKEN?.trim() ?? "";
  if (!adminToken) {
    throw new Error(
      "BOB_WORKER_ADMIN_TOKEN is not set in environment or .env.",
    );
  }
  const workerDir = resolveWorkerDir();
  return { baseUrl, adminToken, workerDir };
}

async function workerFetch<T>(
  pathname: string,
  init: RequestInit = {},
): Promise<T> {
  const { baseUrl, adminToken } = getWorkerConfig();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${adminToken}`);
  if (init.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers,
  });

  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }

  if (!res.ok) {
    const errMsg =
      parsed &&
      typeof parsed === "object" &&
      "error" in parsed &&
      typeof (parsed as { error: unknown }).error === "string"
        ? (parsed as { error: string }).error
        : text || `HTTP ${res.status}`;
    throw new Error(`Bob Worker ${pathname} failed (HTTP ${res.status}): ${errMsg}`);
  }

  return parsed as T;
}

export async function getBobStatus(): Promise<WorkerStatusResponse> {
  return workerFetch<WorkerStatusResponse>("/admin/status", { method: "GET" });
}

export async function getBobMemory(): Promise<BobMemoryResponse> {
  return workerFetch<BobMemoryResponse>("/admin/memory", { method: "GET" });
}

export async function composeBobMessage(
  input: ComposeRequestInput,
): Promise<ComposeResponse> {
  return workerFetch<ComposeResponse>("/admin/compose", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function syncBobMemory(
  input: SyncRequestInput,
): Promise<{ ok: true; synced: true }> {
  return workerFetch<{ ok: true; synced: true }>("/admin/sync", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function runCfTriggersDeploy(
  mode: "paused" | "default",
): Promise<TriggersDeployResult> {
  const { workerDir } = getWorkerConfig();
  const cfArgs = [
    "workers",
    "triggers",
    "deploy",
    ...(mode === "paused" ? ["--mode", "paused"] : []),
  ];

  let command: string;
  let args: string[];
  let env: NodeJS.ProcessEnv = { ...process.env };

  if (process.platform === "win32") {
    const cfCmd = path.join(workerDir, "node_modules", ".bin", "cf.cmd");
    const nodeDir = "C:\\Program Files\\nodejs";
    env = {
      ...process.env,
      PATH: `${nodeDir};${process.env.PATH ?? ""}`,
    };
    command = "cmd.exe";
    args = fs.existsSync(cfCmd)
      ? ["/c", cfCmd, ...cfArgs]
      : ["/c", "npx.cmd", "cf", ...cfArgs];
  } else {
    const cfBin = path.join(workerDir, "node_modules", ".bin", "cf");
    command = fs.existsSync(cfBin) ? cfBin : "npx";
    args = fs.existsSync(cfBin) ? cfArgs : ["cf", ...cfArgs];
  }

  const { stdout, stderr } = await execFileAsync(command, args, {
    cwd: workerDir,
    env,
    timeout: 60_000,
    windowsHide: true,
  });

  return {
    ok: true,
    mode,
    output: [stdout, stderr].filter(Boolean).join("\n").trim(),
  };
}

export async function takeoverBob(
  options: {
    pauseCron?: boolean;
    durationMinutes?: number | null;
    pausedBy?: string;
  } = {},
): Promise<{
  ok: true;
  takeover: TakeoverState;
  cron: TriggersDeployResult | null;
}> {
  const pauseCron = options.pauseCron ?? true;
  const body = {
    pausedBy: options.pausedBy?.trim() || "antigravity-local",
    durationMinutes:
      options.durationMinutes === undefined ? null : options.durationMinutes,
  };

  const stateRes = await workerFetch<{ ok: true; takeover: TakeoverState }>(
    "/admin/takeover",
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );

  let cron: TriggersDeployResult | null = null;
  if (pauseCron) {
    cron = await runCfTriggersDeploy("paused");
  }

  return {
    ok: true,
    takeover: stateRes.takeover,
    cron,
  };
}

export async function releaseBob(
  options: {
    resumeCron?: boolean;
    watermarks?: WatermarkSyncInput[];
  } = {},
): Promise<{
  ok: true;
  takeover: TakeoverState;
  cron: TriggersDeployResult | null;
}> {
  const resumeCron = options.resumeCron ?? true;
  const stateRes = await workerFetch<{ ok: true; takeover: TakeoverState }>(
    "/admin/release",
    {
      method: "POST",
      body: JSON.stringify({
        watermarks: options.watermarks ?? [],
      }),
    },
  );

  let cron: TriggersDeployResult | null = null;
  if (resumeCron) {
    cron = await runCfTriggersDeploy("default");
  }

  return {
    ok: true,
    takeover: stateRes.takeover,
    cron,
  };
}
