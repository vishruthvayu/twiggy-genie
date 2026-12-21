import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { createEvalUser } from "@/lib/auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    body = {};
  }
  try {
    const db = getDb();
    const { user, token } = await createEvalUser(db, {
      diet: body.diet,
      allergens: body.allergens,
      city: body.city,
      budget: body.budget,
    });
    return NextResponse.json({
      token,
      user_id: user.id,
      profile: { city: user.city, diet: user.diet, allergens: user.allergens, budget: user.budget },
    });
  } catch (e) {
    console.error("eval token error", e);
    return NextResponse.json({ error: { code: "internal_error", message: "Could not create test user" } }, { status: 500 });
  }
}
