import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/session";
import { getDb } from "@/lib/db/client";
import { getCartView } from "@/lib/domain/service";
import { fenceUntrusted } from "@/lib/guardrails/sanitize";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return NextResponse.json({ error: { code: "unauthorized", message: "Not authenticated" } }, { status: 401 });
  const view = await getCartView(getDb(), auth.user);
  return NextResponse.json({
    ...view,
    restaurant: view.restaurant
      ? { ...view.restaurant, name: fenceUntrusted(view.restaurant.name, 120), description: fenceUntrusted(view.restaurant.description, 300) }
      : null,
    items: view.items.map((i) => ({ ...i, name: fenceUntrusted(i.name, 120) })),
  });
}
