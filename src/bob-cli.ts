import {
  composeBobMessage,
  getBobMemory,
  getBobStatus,
  releaseBob,
  syncBobMemory,
  takeoverBob,
} from "./bob-worker.js";
import { loadEnv } from "./env.js";

loadEnv();

async function readStdin(): Promise<string> {
  if (process.stdin.isTTY) {
    return "";
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8").trim();
}

async function readPayload<T>(requireInput: boolean): Promise<T> {
  const arg = process.argv[3]?.trim();
  if (arg === "--stdin") {
    const raw = await readStdin();
    return (raw ? JSON.parse(raw) : {}) as T;
  }
  if (arg) {
    return JSON.parse(arg) as T;
  }
  if (requireInput) {
    const raw = await readStdin();
    return (raw ? JSON.parse(raw) : {}) as T;
  }
  return {} as T;
}

async function main(): Promise<void> {
  const command = process.argv[2]?.trim();

  switch (command) {
    case "status": {
      const result = await getBobStatus();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "memory": {
      const result = await getBobMemory();
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "compose": {
      const payload = await readPayload<Parameters<typeof composeBobMessage>[0]>(true);
      if (!payload.prompt?.trim()) {
        throw new Error("compose requires a JSON payload with a non-empty prompt.");
      }
      const result = await composeBobMessage(payload);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "sync": {
      const payload = await readPayload<Parameters<typeof syncBobMemory>[0]>(true);
      const result = await syncBobMemory(payload);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "takeover": {
      const payload = await readPayload<Parameters<typeof takeoverBob>[0]>(false);
      const result = await takeoverBob(payload);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "release": {
      const payload = await readPayload<Parameters<typeof releaseBob>[0]>(false);
      const result = await releaseBob(payload);
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    default:
      throw new Error(
        "Usage: node dist/bob-cli.js <status|memory|compose|sync|takeover|release> [json|--stdin]",
      );
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(JSON.stringify({ ok: false, error: message }));
  process.exit(1);
});
