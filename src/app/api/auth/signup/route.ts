import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { createUser, findUserByEmail, issueToken } from "@/lib/auth";
import { SESSION_COOKIE, sessionCookieOptions } from "@/lib/session";

export const runtime = "nodejs";

function publicUser(u: { id: string; email: string; name: string; city: string; address: string; diet: string; allergens: string[]; budget: number }) {
  return { id: u.id, email: u.email, name: u.name, city: u.city, address: u.address, diet: u.diet, allergens: u.allergens, budget: u.budget };
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => ({}));
  const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body.password === "string" ? body.password : "";
  if (!email || !email.includes("@") || password.length < 6) {
    return NextResponse.json({ error: { code: "invalid_input", message: "Valid email and password (6+ chars) required" } }, { status: 400 });
  }
  const db = getDb();
  if (await findUserByEmail(db, email)) {
    return NextResponse.json({ error: { code: "invalid_input", message: "Email already registered" } }, { status: 409 });
  }
  const user = await createUser(db, {
    email,
    password,
    name: body.name,
    city: body.city,
    address: body.address,
    diet: body.diet,
    allergens: body.allergens,
    budget: body.budget,
  });
  const token = await issueToken(db, user.id, "session");
  const res = NextResponse.json({ user: publicUser(user) });
  res.cookies.set(SESSION_COOKIE, token, sessionCookieOptions());
  return res;
}
