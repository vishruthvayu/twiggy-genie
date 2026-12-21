import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { findUserByEmail, issueToken, verifyPassword } from "@/lib/auth";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

export const runtime = "nodejs";

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  const db = getDb();
  const user = await findUserByEmail(db, email);
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    return NextResponse.json({ error: { code: "invalid_input", message: "Invalid email or password" } }, { status: 401 });
  }
  const token = await issueToken(db, user.id, "session");
  const res = NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name, city: user.city, address: user.address, diet: user.diet, allergens: user.allergens, budget: user.budget },
  });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
}
