import { NextRequest } from "next/server";
import { getSessionToken, getSessionUser } from "@/lib/session";
import { getDb } from "@/lib/db/client";
import { deriveOrderStatus } from "@/lib/domain/service";
import { eq } from "drizzle-orm";
import { orders } from "@/lib/db/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      const tick = async () => {
        const fresh = (await db.select().from(orders).where(eq(orders.id, id)).limit(1))[0];
        if (!fresh) return true;
        const status = deriveOrderStatus(fresh);
        if (status !== last) {
          last = status;
          send("status", { order_id: fresh.id, status, placed_at: fresh.placedAt.toISOString(), eta_min: fresh.etaMin });
        }
        return status === "DELIVERED" || status === "CANCELLED";
      };
      let timer: ReturnType<typeof setInterval> | null = null;
      const cleanup = () => {
        if (timer) clearInterval(timer);
        timer = null;
        try {
          controller.close();
        } catch {}
      };
      try {
        const done = await tick();
        if (done) {
          cleanup();
          return;
        }
        timer = setInterval(async () => {
          try {
            if (await tick()) cleanup();
          } catch {
            cleanup();
          }
        }, 2000);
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
    },
  });
}
