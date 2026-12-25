import { bindings, defineConfig, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "enforcer-bob-worker",
    entrypoint,
    compatibilityDate: "2026-12-22",
    compatibilityFlags: ["nodejs_compat"],
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 1 },
    },
    // 1-minute UTC tick; Asia/Beirut active hours (09:00-00:59) and DST are enforced in src/time.ts.
    // Pass --mode paused to detach the cron trigger completely while keeping HTTP endpoints live.
    triggers:
      mode === "paused"
        ? []
        : [triggers.scheduled({ schedule: "* * * * *" })],
    env: {
      DB: bindings.d1({
        name: "enforcer-bob-db",
        id: "7c41691f-4c59-4555-838f-0562914d0f7d",
      }),
      GEMINI_MODEL: bindings.text("gemini-helium"),
      DISCORD_BOT_TOKEN: bindings.secret(),
      GEMINI_API_KEY: bindings.secret(),
      ADMIN_TOKEN: bindings.secret(),
    },
  },
}));
