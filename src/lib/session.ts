import { cookies } from "next/headers";
import { NextRequest } from "next/server";
import { getDb } from "@/lib/db/client";
import { authenticateBearer } from "@/lib/auth";
import type { UserRow } from "@/lib/db/schema";

export const SESSION_COOKIE = "twiggy_session";

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 30 * 24 * 60 * 60,
  };
}

/** Raw session token from the HttpOnly cookie (never the DB hash). */
export async function getSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE)?.value ?? null;
}

export async function getSessionUser(): Promise<UserRow | null> {
  const raw = await getSessionToken();
  if (!raw) return null;
  return authenticateBearer(getDb(), raw);
}

/** Auth for API routes: HttpOnly cookie first, then Authorization: Bearer (used by evals/CLI). */
export async function authenticateRequest(req: NextRequest): Promise<{ user: UserRow; rawToken: string } | null> {
  const cookieToken = req.cookies.get(SESSION_COOKIE)?.value;
  if (cookieToken) {
    const user = await authenticateBearer(getDb(), cookieToken);
    if (user) return { user, rawToken: cookieToken };
  }
  const auth = req.headers.get("authorization") ?? "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m) {
    const raw = m[1].trim();
    const user = await authenticateBearer(getDb(), raw);
    if (user) return { user, rawToken: raw };
  }
  return null;
}
