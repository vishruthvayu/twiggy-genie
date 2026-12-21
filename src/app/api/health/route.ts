import { NextResponse } from "next/server";

export const dynamic = "force-static";
export const revalidate = false;

// DB-free static health check so uptime pings never consume Neon compute hours.
export async function GET() {
  return NextResponse.json({ status: "ok", service: "twiggy-genie", time: new Date().toISOString() });
}
