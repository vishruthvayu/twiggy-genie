import { NextRequest, NextResponse } from "next/server";
import { getDb } from "@/lib/db/client";
import { getSessionUser } from "@/lib/session";
import { updateProfile } from "@/lib/domain/service";
import { DomainError } from "@/lib/domain/errors";

export const runtime = "nodejs";

function publicUser(u: { id: string; email: string; name: string; city: string; address: string; diet: string; allergens: string[]; budget: number }) {
  return { id: u.id, email: u.email, name: u.name, city: u.city, address: u.address, diet: u.diet, allergens: u.allergens, budget: u.budget };
}

export async function GET() {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: { code: "unauthorized", message: "Not logged in" } }, { status: 401 });
  return NextResponse.json({ user: publicUser(user) });
}

export async function PATCH(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: { code: "unauthorized", message: "Not logged in" } }, { status: 401 });
  const body = await req.json().catch(() => ({}));
  try {
    const updated = await updateProfile(getDb(), user.id, {
      name: body.name,
      city: body.city,
      address: body.address,
      diet: body.diet,
      allergens: body.allergens,
      budget: body.budget,
    });
    return NextResponse.json({ user: publicUser(updated) });
  } catch (e) {
    if (e instanceof DomainError) return NextResponse.json({ error: e.toPayload() }, { status: 400 });
    throw e;
  }
}
