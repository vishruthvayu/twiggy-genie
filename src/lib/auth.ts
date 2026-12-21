import { eq, and, gt, desc } from "drizzle-orm";
import { randomUUID, randomBytes, createHash } from "crypto";
import bcrypt from "bcryptjs";
import { authTokens, users, type UserRow } from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import { normalizeAllergens } from "@/lib/guardrails";
import { CITY_CENTERS, normalizeCity, normalizeDiet, type City } from "@/lib/domain/constants";

export function generateRawToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(raw: string): string {
  return createHash("sha256").update(raw).digest("hex");
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, 10);
}

export async function verifyPassword(password: string, hash: string | null): Promise<boolean> {
  if (!hash) return false;
  return bcrypt.compare(password, hash);
}

export async function issueToken(
  db: Db,
  userId: string,
  kind: "session" | "eval",
  ttlDays = 30,
): Promise<string> {
  const raw = generateRawToken();
  const expiresAt = new Date(Date.now() + ttlDays * 24 * 60 * 60 * 1000);
  await db.insert(authTokens).values({
    id: randomUUID(),
    userId,
    tokenHash: hashToken(raw),
    kind,
    expiresAt,
  });
  return raw;
}

export async function authenticateBearer(db: Db, rawToken: string): Promise<UserRow | null> {
  if (!rawToken) return null;
  const hash = hashToken(rawToken);
  const rows = await db
    .select({ user: users })
    .from(authTokens)
    .innerJoin(users, eq(authTokens.userId, users.id))
    .where(and(eq(authTokens.tokenHash, hash), gt(authTokens.expiresAt, new Date())))
    .limit(1);
  return rows[0]?.user ?? null;
}

export type SignupInput = {
  email: string;
  password: string;
  name?: string;
  city?: string;
  address?: string;
  diet?: string;
  allergens?: unknown;
  budget?: number;
};

export async function createUser(db: Db, input: SignupInput): Promise<UserRow> {
  const email = input.email.trim().toLowerCase();
  const city = normalizeCity(input.city);
  const center = CITY_CENTERS[city as City];
  const diet = normalizeDiet(input.diet);
  const allergens = normalizeAllergens(input.allergens);
  const budget = Number.isFinite(Number(input.budget)) && Number(input.budget) > 0 ? Math.round(Number(input.budget)) : 500;
  const id = randomUUID();
  await db.insert(users).values({
    id,
    email,
    passwordHash: input.password ? await hashPassword(input.password) : null,
    name: input.name?.trim() || email.split("@")[0] || "Guest",
    city,
    address: input.address?.trim() || `${city} city centre`,
    lat: center.lat,
    lng: center.lng,
    diet,
    allergens,
    budget,
  });
  return (await db.select().from(users).where(eq(users.id, id)).limit(1))[0];
}

export async function createEvalUser(
  db: Db,
  input: { diet?: unknown; allergens?: unknown; city?: unknown; budget?: unknown },
): Promise<{ user: UserRow; token: string }> {
  const unique = randomUUID();
  const email = `eval_${unique}@twiggy.test`;
  const user = await createUser(db, {
    email,
    password: "",
    name: `Eval ${unique.slice(0, 8)}`,
    city: typeof input.city === "string" ? input.city : undefined,
    diet: typeof input.diet === "string" ? input.diet : undefined,
    allergens: input.allergens,
    budget: Number.isFinite(Number(input.budget)) ? Number(input.budget) : 500,
  });
  const token = await issueToken(db, user.id, "eval");
  return { user, token };
}

export async function findUserByEmail(db: Db, email: string): Promise<UserRow | null> {
  const rows = await db
    .select()
    .from(users)
    .where(eq(users.email, email.trim().toLowerCase()))
    .limit(1);
  return rows[0] ?? null;
}

export async function getLastOrderForUser(db: Db, userId: string) {
  // used by G2 preference memory
  const { orders } = await import("@/lib/db/schema");
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, userId))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  return rows[0] ?? null;
}
