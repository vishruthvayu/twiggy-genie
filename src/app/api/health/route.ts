import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";

export const dynamic = "force-dynamic";

// Dynamic health check: runs a lightweight SELECT 1 so the response is never
// statically prerendered with a stale build-time timestamp.
export async function GET() {
  try {
    await getDb().execute(sql`SELECT 1`);
  } catch (e) {
    return NextResponse.json(
      { status: "error", service: "twiggy-genie", time: new Date().toISOString(), error: e instanceof Error ? e.message : "db error" },
      { status: 500 },
    );
  }
  return NextResponse.json({ status: "ok", service: "twiggy-genie", time: new Date().toISOString() });
}
