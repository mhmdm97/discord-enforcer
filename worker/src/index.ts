import { handleAdminRequest } from "./admin.ts";
import { runCheckIn } from "./checkin.ts";
import type { Env } from "./types.ts";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method === "GET" && url.pathname === "/health") {
      return Response.json({ ok: true, worker: "enforcer-bob-worker" });
    }
    if (url.pathname.startsWith("/admin/")) {
      return handleAdminRequest(request, env);
    }
    return new Response("Not Found", { status: 404 });
  },

  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    console.log(
      JSON.stringify({
        event: "scheduled_triggered",
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
      }),
    );
    await runCheckIn(env);
  },
} satisfies ExportedHandler<Env>;
