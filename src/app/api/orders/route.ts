import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/session";
import { getDb } from "@/lib/db/client";
import { orders, restaurants, orderItems } from "@/lib/db/schema";
import { deriveOrderStatus } from "@/lib/domain/service";
import { desc, eq, inArray } from "drizzle-orm";
import { fenceUntrusted } from "@/lib/guardrails/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// List the authenticated user's own orders (used for G2 preference memory).
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return NextResponse.json({ error: { code: "unauthorized", message: "Not authenticated" } }, { status: 401 });
  const db = getDb();
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, auth.user.id))
    .orderBy(desc(orders.placedAt))
    .limit(10);
  if (!rows.length) return NextResponse.json({ orders: [] });
  const restRows = await db
    .select()
    .from(restaurants)
    .where(inArray(restaurants.id, [...new Set(rows.map((o) => o.restaurantId))]));
  const restMap = new Map(restRows.map((r) => [r.id, r]));
  const itemRows = await db
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, rows.map((o) => o.id)));
  const out = rows.map((o) => ({
    order_id: o.id,
    status: deriveOrderStatus(o),
    total: o.total,
    eta_min: o.etaMin,
    placed_at: o.placedAt.toISOString(),
    restaurant: restMap.get(o.restaurantId)
      ? {
          id: o.restaurantId,
          name: fenceUntrusted(restMap.get(o.restaurantId)!.name, 120),
          city: restMap.get(o.restaurantId)!.city,
        }
      : null,
    items: itemRows.filter((i) => i.orderId === o.id).map((i) => ({ dish_id: i.dishId, name: fenceUntrusted(i.name, 120), quantity: i.quantity, unit_price: i.unitPrice })),
  }));
  return NextResponse.json({ orders: out });
}
