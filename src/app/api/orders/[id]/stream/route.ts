import { NextRequest } from "next/server";
import { getSessionToken, getSessionUser } from "@/lib/session";
import { getDb } from "@/lib/db/client";
import { deriveOrderStatus } from "@/lib/domain/service";
import { eq } from "drizzle-orm";
import { orders } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Orders take ~120s to reach DELIVERED, longer than Vercel's 60s function limit.
// Close gracefully at ~45s; the client's EventSource auto-reconnects (retry: 2000)
// to a fresh stream that picks up the current DB-derived status.
const STREAM_MAX_MS = 45_000;
const POLL_INTERVAL_MS = 2_000;

// G3: live order tracking pushed over SSE. Status is derived purely from DB placed_at.
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  // Cookie auth for browser EventSource, or Bearer token for eval/CLI clients.
  let user = await getSessionUser();
  if (!user) {
    const auth = req.headers.get("authorization") ?? "";
    const m = auth.match(/^Bearer\s+(.+)$/i);
    if (m) {
      const { authenticateBearer } = await import("@/lib/auth");
      user = await authenticateBearer(getDb(), m[1].trim());
    }
  }
  if (!user) return new Response("Unauthorized", { status: 401 });
  void getSessionToken;
  const { id } = await ctx.params;
  const db = getDb();
  const rows = await db.select().from(orders).where(eq(orders.id, id)).limit(1);
  const order = rows[0];
  if (!order || order.userId !== user.id) return new Response("Not found", { status: 404 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let last = "";
      let closed = false;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let deadlineTimer: ReturnType<typeof setTimeout> | null = null;
      let inFlight = false;

      const send = (event: string, data: unknown) => {
        if (closed) return;
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (pollTimer) clearInterval(pollTimer);
        if (deadlineTimer) clearTimeout(deadlineTimer);
        pollTimer = null;
        deadlineTimer = null;
        req.signal.removeEventListener("abort", cleanup);
        try {
          controller.close();
        } catch {}
      };

      const tick = async (): Promise<boolean> => {
        const fresh = (await db.select().from(orders).where(eq(orders.id, id)).limit(1))[0];
        if (!fresh) return true;
        const status = deriveOrderStatus(fresh);
        if (status !== last) {
          last = status;
          send("status", { order_id: fresh.id, status, placed_at: fresh.placedAt.toISOString(), eta_min: fresh.etaMin });
        }
        return status === "DELIVERED" || status === "CANCELLED";
      };

      try {
        // Reconnect hint sent before any events so native EventSource retries in 2s.
        controller.enqueue(encoder.encode("retry: 2000\n\n"));
        const done = await tick();
        if (done) {
          cleanup();
          return;
        }
        pollTimer = setInterval(async () => {
          if (inFlight || closed) return;
          inFlight = true;
          try {
            if (await tick()) cleanup();
          } catch {
            cleanup();
          } finally {
            inFlight = false;
          }
        }, POLL_INTERVAL_MS);
        // Gracefully end before Vercel's 60s runtime timeout; client reconnects.
        deadlineTimer = setTimeout(cleanup, STREAM_MAX_MS);
        req.signal.addEventListener("abort", cleanup);
      } catch {
        cleanup();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
