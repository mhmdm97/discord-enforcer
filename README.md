# Enforcer Bob — Family Discord Manager & Cloudflare Worker

Unified repository for managing the **Family** Discord server (`543915594236297219`) and **Enforcer Bob** (`Enforcer Bob#3178`), both locally and from new or remote cloud sessions.

## Repository Layout

```text
.
├── AGENTS.md          # Agent instructions, persona rules, and remote session runbook
├── BOB_MEMORY.md      # Archived early snapshot (live memory lives in Cloudflare D1)
├── .env.example       # Template for required environment variables (no secrets)
├── src/
│   ├── index.ts       # Local Discord MCP server (18 Discord tools + 6 Bob Worker tools)
│   ├── bob-worker.ts  # Cross-platform client for /admin/* + Cloudflare cron pause/resume
│   ├── bob-cli.ts     # CLI wrapper: status, memory, compose, sync, takeover, release
│   ├── discord.ts     # Discord.js client helpers & hierarchy guards
│   └── env.ts         # .env loader (keeps stdout clean for MCP stdio)
└── worker/            # Canonical Cloudflare Worker project (cf CLI + cloudflare.config.ts)
    ├── cloudflare.config.ts
    ├── migrations/    # D1 schema, initial seed, and takeover control migrations
    ├── src/           # Worker runtime, D1 layer, Gemini Helium pipeline, /admin/* API
    ├── test/          # Node test suite
    └── README.md      # Worker-specific setup & deploy docs
```

## Live Infrastructure

| Resource | Value |
|---|---|
| Worker URL | `https://enforcer-bob-worker.mhmdmor97.workers.dev` |
| D1 Database | `enforcer-bob-db` (`7c41691f-4c59-4555-838f-0562914d0f7d`) |
| Cloudflare Account ID | `becfcce518ef1eccc6bc74c50468a4d3` |
| Model | `gemini-helium` (Free Tier) |
| Schedule | `* * * * *` (active `09:00–00:59 Asia/Beirut`, quiet `01:00–08:59`) |

## Local Setup

```bash
npm ci
npm run build
cp .env.example .env   # fill in real values locally; never commit .env
```

Quick CLI commands:

```bash
npm run bob:status     # Live stage, interaction count, model, takeover state
npm run bob:memory     # Full live D1 memory (quirks, lore, impressions, log, watermarks)
npm run bob:takeover   # Set D1 paused=1 AND detach Cloudflare Cron Trigger (--mode paused)
npm run bob:release    # Clear D1 paused=0 AND re-attach * * * * * Cron Trigger

# Draft or send via exact hosted gemini-helium + live D1 pipeline
echo '{"prompt":"Reply briefly.","channelId":"543915594236297225","send":false}' | node dist/bob-cli.js compose
```

## Remote Cloud Sessions

Add only the secrets needed for what that session will do (never commit secrets to git):

| Secret Env Var | Unlocks |
|---|---|
| `BOB_WORKER_ADMIN_TOKEN` | Full Bob parity: `/admin/status`, `/admin/memory`, `/admin/compose` (draft & send using Worker's encrypted Discord/Gemini keys), `/admin/sync`, and D1 pause/release |
| `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID` | Actual Cloudflare Cron Trigger detach/re-attach (`triggers:pause` / `triggers:resume`), D1 migrations, and Worker deploys |
| `DISCORD_BOT_TOKEN` | Direct Discord server administration (channels, roles, permissions) |

See [AGENTS.md](./AGENTS.md) for the complete agent workflow and `curl` templates, and [worker/README.md](./worker/README.md) for Cloudflare Worker details.
