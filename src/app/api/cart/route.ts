import { NextRequest, NextResponse } from "next/server";
import { authenticateRequest } from "@/lib/session";
import { getDb } from "@/lib/db/client";
import { getCartView } from "@/lib/domain/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// UI-facing cart endpoint: return plain menu data (no LLM prompt fences).
// Untrusted-data fencing is applied only at the /mcp output boundary.
export async function GET(req: NextRequest) {
  const auth = await authenticateRequest(req);
  if (!auth) return NextResponse.json({ error: { code: "unauthorized", message: "Not authenticated" } }, { status: 401 });
  const view = await getCartView(getDb(), auth.user);
  return NextResponse.json(view);
}
