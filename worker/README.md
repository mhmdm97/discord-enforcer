# Enforcer Bob — Cloudflare Worker

A **\$0/month** Cloudflare Worker powering **Enforcer Bob** on the **Family** Discord server (`543915594236297219`).

- **Runtime:** Cloudflare Workers using **`cf` CLI + `cloudflare.config.ts`** (no `wrangler.*` config files).
- **Schedule:** `* * * * *` (1-minute UTC tick). `Asia/Beirut` active window (`09:00–00:59`) and DST are enforced in `src/time.ts` so quiet hours (`01:00–08:59`) incur zero Discord/Gemini calls.
- **Database:** Cloudflare D1 **`enforcer-bob-db`** (`7c41691f-4c59-4555-838f-0562914d0f7d`, region `WEUR`) storing `bot_state` (including `paused`, `paused_by`, `paused_until`), `channel_watermarks`, `quirks`, `server_lore`, `member_impressions`, and `interaction_log`.
- **LLM:** Gemini API Free Tier (**`gemini-helium`** via `x-goog-api-key` header, strict JSON schema output).
- **Discord:** REST API via `fetch` (zero runtime dependencies).

---

## Configuration & Mode-Aware Cron Trigger

`cloudflare.config.ts` uses `defineConfig(({ mode }) => ...)` so you can detach the Cron Trigger completely while keeping HTTP endpoints live:

- **Default mode:** `triggers: [triggers.scheduled({ schedule: "* * * * *" })]`
- **Paused mode (`--mode paused`):** `triggers: []` (zero scheduled invocations, zero wasted logs/D1 reads)

```bash
npm run triggers:pause   # cf workers triggers deploy --mode paused
npm run triggers:resume  # cf workers triggers deploy
```

> **Note:** Do **not** pass `--prebuilt` when switching modes; `cf workers triggers deploy` must evaluate `cloudflare.config.ts` for the chosen mode.

---

## Encrypted Secrets (Never Commit)

Set these on Cloudflare (Dashboard or `cf workers secrets update <NAME> --worker enforcer-bob-worker --type secret_text`):

| Secret Name | Purpose |
|---|---|
| `DISCORD_BOT_TOKEN` | Read/send Discord messages via REST API |
| `GEMINI_API_KEY` | Call Gemini (`gemini-helium`) |
| `ADMIN_TOKEN` | Constant-time SHA-256 Bearer auth for `/admin/*` endpoints |

---

## HTTP Endpoints

- `GET /health` *(public)* — `{ "ok": true, "worker": "enforcer-bob-worker" }`
- Authenticated via `Authorization: Bearer <ADMIN_TOKEN>`:
  - `GET /admin/status` — live stage, interaction count, model, and takeover state
  - `GET /admin/memory` — full live D1 memory (quirks, lore, impressions, recent log, watermarks, takeover state)
  - `POST /admin/compose` — draft (or send when `send: true`) through the exact `gemini-helium` + live D1 pipeline, syncing watermarks and logs when sent
  - `POST /admin/sync` — record locally sent replies, advance watermarks, append logs, or add earned memory entries
  - `POST /admin/takeover` — set `bot_state.paused = 1` (optional `pausedBy`, `durationMinutes` lease) for immediate cutoff
  - `POST /admin/release` — optionally sync final `watermarks` and clear `bot_state.paused = 0`

---

## Development, Migrations & Deployment

```bash
npm ci
npm run typecheck
npm test

# Apply migrations remotely
npx cf d1 migrations apply 7c41691f-4c59-4555-838f-0562914d0f7d

# Build & deploy Worker
npm run build
npx cf deploy --prebuilt

# Pause or resume Cron Trigger
npm run triggers:pause
npm run triggers:resume
```

For non-interactive CI / remote cloud sessions, set `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID=becfcce518ef1eccc6bc74c50468a4d3` in the session environment.
