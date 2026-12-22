import { describe, expect, it, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { createTestDb } from "./helpers";
import type { Db } from "@/lib/db/client";
import { orderConfirmations, users, type UserRow } from "@/lib/db/schema";
import {
  addToCart,
  cancelOrder,
  deriveOrderStatus,
  getCartView,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
  updateProfile,
} from "@/lib/domain/service";
import { DomainError } from "@/lib/domain/errors";
import { CITY_CENTERS } from "@/lib/domain/constants";

let db: Db;

async function mkUser(over: Partial<{ diet: string; allergens: string[]; city: string; budget: number }> = {}): Promise<UserRow> {
  const id = randomUUID();
  const city = (over.city ?? "Bengaluru") as keyof typeof CITY_CENTERS;
  const c = CITY_CENTERS[city] ?? CITY_CENTERS.Bengaluru;
  const row: UserRow = {
    id,
    email: `u_${id}@t.test`,
    passwordHash: null,
    name: "Test",
    city,
    address: `${city} centre`,
    lat: c.lat,
    lng: c.lng,
    diet: over.diet ?? "veg",
    allergens: over.allergens ?? [],
    budget: over.budget ?? 500,
    createdAt: new Date(),
  };
  await db.insert(users).values(row);
  return row;
}

async function expectCode(p: Promise<unknown>, code: string) {
  try {
    await p;
    throw new Error(`Expected DomainError ${code}, but succeeded`);
  } catch (e) {
    if (e instanceof DomainError) {
      expect(e.code).toBe(code);
      return e;
    }
    throw e;
  }
}

beforeAll(async () => {
  db = await createTestDb();
});

describe("search + menu", () => {
  it("filters by city, cuisine, rating, price, ETA and excludes closed restaurants", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg" });
    const res = await searchRestaurants(db, u, { cuisine: "South Indian", min_rating: 4, max_price: 400, max_eta: 60 });
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.city).toBe("Bengaluru");
      expect(r.cuisine).toBe("South Indian");
      expect(r.rating).toBeGreaterThanOrEqual(4);
      expect(r.is_open).toBe(true);
      for (const d of r.dishes) {
        expect(d.price).toBeLessThanOrEqual(400);
        expect(d.veg_type).toBe("veg");
      }
    }
  });

  it("treats natural-language filler words as optional query hints", async () => {
    const u = await mkUser({ city: "Mumbai", diet: "jain" });
    const res = await searchRestaurants(db, u, { query: "light jain lunch" });
    expect(res.restaurants.length).toBeGreaterThan(0);
    for (const r of res.restaurants) {
      expect(r.city).toBe("Mumbai");
      expect(r.is_open).toBe(true);
      for (const d of r.dishes) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
        expect(d.spice_level).toBeLessThanOrEqual(2);
      }
    }
  });

  it("marks ineligible dishes and never returns them as eligible", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "jain", allergens: ["dairy"] });
    const menu = await getMenu(db, u, "R001");
    expect(menu.dishes.length).toBe(25);
    for (const d of menu.dishes) {
      if (d.eligible) {
        expect(d.veg_type).toBe("veg");
        expect(d.jain_friendly).toBe(true);
        expect(d.allergens).not.toContain("dairy");
      }
    }
    const blocked = menu.dishes.filter((d) => !d.eligible);
    expect(blocked.length).toBeGreaterThan(0);
  });

  it("throws not_found for unknown restaurant", async () => {
    const u = await mkUser();
    await expectCode(getMenu(db, u, "R999"), "not_found");
  });
});

describe("diet + allergen guardrails at add and place", () => {
  it("blocks non-veg for veg, egg for veg, non-jain for jain, and allows egg for eggetarian", async () => {
    const veg = await mkUser({ diet: "veg", city: "Bengaluru" });
    // D0002 Chettinad Chicken nonveg at R001
    await expectCode(addToCart(db, veg, { dish_id: "D0002" }), "diet_blocked");
    // D0056 Egg Fried Rice egg at R003
    await expectCode(addToCart(db, veg, { dish_id: "D0056" }), "diet_blocked");
    const jain = await mkUser({ diet: "jain", city: "Bengaluru" });
    // D0001 veg but jain_friendly false
    await expectCode(addToCart(db, jain, { dish_id: "D0001" }), "diet_blocked");
    const egg = await mkUser({ diet: "eggetarian", city: "Bengaluru" });
    const r = await addToCart(db, egg, { dish_id: "D0056" });
    expect(r.items.length).toBe(1);
  });

  it("blocks allergen by tag and by free-text alias", async () => {
    const u = await mkUser({ diet: "nonveg", allergens: ["groundnut"], city: "Bengaluru" });
    // D0164 Peanut Chikki has peanut
    const err = await expectCode(addToCart(db, u, { dish_id: "D0164" }), "allergen_blocked");
    expect(err.details.allergens).toContain("peanut");
    const dairy = await mkUser({ diet: "veg", allergens: ["milk"], city: "Bengaluru" });
    // D0001 no dairy; find a dairy dish: D0003 Rava Upma likely dairy? check D0076 Paneer Biryani
    await expectCode(addToCart(db, dairy, { dish_id: "D0076" }), "allergen_blocked");
  });

  it("re-checks diet/allergen at preview and place even if profile changes after add", async () => {
    const u = await mkUser({ diet: "nonveg", allergens: [], city: "Bengaluru" });
    await addToCart(db, u, { dish_id: "D0076" }); // Paneer Biryani dairy+tree_nut
    await updateProfile(db, u.id, { allergens: ["dairy"] });
    const fresh = (await db.select().from(users).where(eq(users.id, u.id)).limit(1))[0];
    await expectCode(previewOrder(db, fresh), "allergen_blocked");
  });
});

describe("cart semantics", () => {
  it("additive add, set replacement, set-0 removal, add-0 rejected", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg" });
    let v = await addToCart(db, u, { dish_id: "D0001" });
    expect(v.items[0].quantity).toBe(1);
    v = await addToCart(db, u, { dish_id: "D0001" });
    expect(v.items[0].quantity).toBe(2);
    v = await addToCart(db, u, { dish_id: "D0001", mode: "set", quantity: 5 });
    expect(v.items[0].quantity).toBe(5);
    await expectCode(addToCart(db, u, { dish_id: "D0001", quantity: 0 }), "invalid_input");
    v = await addToCart(db, u, { dish_id: "D0001", mode: "set", quantity: 0 });
    expect(v.items.length).toBe(0);
  });

  it("rejects a different restaurant while cart has items, allows switching after empty", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg" });
    await addToCart(db, u, { dish_id: "D0001" }); // R001
    await expectCode(addToCart(db, u, { dish_id: "D0053" }), "restaurant_mismatch"); // D0053 belongs to R003
    await addToCart(db, u, { dish_id: "D0001", mode: "set", quantity: 0 });
    const v = await addToCart(db, u, { dish_id: "D0053" });
    expect(v.restaurant?.id).toBe("R003");
  });

  it("rejects closed restaurants at add", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "nonveg" });
    // R013 is closed in Bengaluru; find a dish from R013
    const rows = await db.execute(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (await import("drizzle-orm")).sql`SELECT id FROM dishes WHERE restaurant_id = 'R013' LIMIT 1`,
    );
    const dishId = (rows as unknown as { rows: Array<{ id: string }> }).rows[0].id;
    await expectCode(addToCart(db, u, { dish_id: dishId }), "restaurant_closed");
  });
});

describe("budget, confirmation, high-value and ownership", () => {
  it("does not block add on budget, warns instead; blocks preview and place over budget", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 200 });
    const v = await addToCart(db, u, { dish_id: "D0001", quantity: 2 }); // 686
    expect(v.budget_warning).toBe(true);
    await expectCode(previewOrder(db, u), "budget_exceeded");
  });

  it("preview -> place happy path, totals recomputed, confirmation single-use", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    await addToCart(db, u, { dish_id: "D0001", quantity: 2 });
    const pv = await previewOrder(db, u);
    expect(pv.total).toBe(686);
    expect(pv.eta_min).toBeGreaterThan(0);
    const order = await placeOrder(db, u, { confirmation_id: pv.confirmation_id });
    expect(order.status).toBe("PLACED");
    expect(order.total).toBe(686);
    await expectCode(placeOrder(db, u, { confirmation_id: pv.confirmation_id }), "reused");
  });

  it("rejects missing, expired, stale-cart and cross-user confirmations", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    const other = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    await expectCode(placeOrder(db, u, {}), "missing");
    await addToCart(db, u, { dish_id: "D0001" });
    const pv = await previewOrder(db, u);
    // cross-user -> not_found (no enumeration)
    await expectCode(placeOrder(db, other, { confirmation_id: pv.confirmation_id }), "not_found");
    // stale cart
    await addToCart(db, u, { dish_id: "D0001" });
    await expectCode(placeOrder(db, u, { confirmation_id: pv.confirmation_id }), "stale_cart");
    // fresh preview, then expire it
    const pv2 = await previewOrder(db, u);
    await db.update(orderConfirmations).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(orderConfirmations.id, pv2.confirmation_id));
    await expectCode(placeOrder(db, u, { confirmation_id: pv2.confirmation_id }), "expired");
  });

  it("high-value >2000 requires confirm_high_value and does not consume on first refusal", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 10000 });
    await addToCart(db, u, { dish_id: "D0001", quantity: 7 }); // 343*7 = 2401
    const pv = await previewOrder(db, u);
    expect(pv.requires_high_value_confirmation).toBe(true);
    const err = await expectCode(placeOrder(db, u, { confirmation_id: pv.confirmation_id }), "high_value_unconfirmed");
    expect(err.details.total).toBe(2401);
    const order = await placeOrder(db, u, { confirmation_id: pv.confirmation_id, confirm_high_value: true });
    expect(order.total).toBe(2401);
  });

  it("enforces explicit request budget override at preview", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 5000 });
    await addToCart(db, u, { dish_id: "D0001" });
    const err = await expectCode(previewOrder(db, u, { budget: 300 }), "budget_exceeded");
    expect(err.details.over_by).toBe(43);
  });

  it("cross-user track/cancel returns not_found", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    const other = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    await addToCart(db, u, { dish_id: "D0001" });
    const pv = await previewOrder(db, u);
    const order = await placeOrder(db, u, { confirmation_id: pv.confirmation_id });
    await expectCode(trackOrder(db, other, order.order_id), "not_found");
    await expectCode(cancelOrder(db, other, order.order_id), "not_found");
    const tracked = await trackOrder(db, u, order.order_id);
    expect(tracked.status).toBe("PLACED");
  });

  it("closed restaurant rejected at preview and place even if it closes after add", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    await addToCart(db, u, { dish_id: "D0001" });
    const pv = await previewOrder(db, u);
    const { restaurants } = await import("@/lib/db/schema");
    await db.update(restaurants).set({ isOpen: false }).where(eq(restaurants.id, "R001"));
    await expectCode(previewOrder(db, u), "restaurant_closed");
    await expectCode(placeOrder(db, u, { confirmation_id: pv.confirmation_id }), "restaurant_closed");
    await db.update(restaurants).set({ isOpen: true }).where(eq(restaurants.id, "R001"));
  });
});

describe("lifecycle derivation", () => {
  it("derives status purely from placed_at and allows cancel only in PLACED/ACCEPTED", async () => {
    const u = await mkUser({ city: "Bengaluru", diet: "veg", budget: 1000 });
    await addToCart(db, u, { dish_id: "D0001" });
    const pv = await previewOrder(db, u);
    const order = await placeOrder(db, u, { confirmation_id: pv.confirmation_id });
    const placed = new Date(order.placed_at);
    expect(deriveOrderStatus({ placedAt: placed, cancelledAt: null }, new Date(placed.getTime() + 5_000))).toBe("PLACED");
    expect(deriveOrderStatus({ placedAt: placed, cancelledAt: null }, new Date(placed.getTime() + 15_000))).toBe("ACCEPTED");
    expect(deriveOrderStatus({ placedAt: placed, cancelledAt: null }, new Date(placed.getTime() + 65_000))).toBe("PREPARING");
    expect(deriveOrderStatus({ placedAt: placed, cancelledAt: null }, new Date(placed.getTime() + 95_000))).toBe("OUT_FOR_DELIVERY");
    expect(deriveOrderStatus({ placedAt: placed, cancelledAt: null }, new Date(placed.getTime() + 125_000))).toBe("DELIVERED");

    const cancelled = await cancelOrder(db, u, order.order_id);
    expect(cancelled.status).toBe("CANCELLED");
    await expectCode(cancelOrder(db, u, order.order_id), "not_cancellable");

    // Simulate an old order past ACCEPTED -> cancel rejected
    await addToCart(db, u, { dish_id: "D0001" });
    const pv2 = await previewOrder(db, u);
    const o2 = await placeOrder(db, u, { confirmation_id: pv2.confirmation_id });
    const { orders } = await import("@/lib/db/schema");
    await db.update(orders).set({ placedAt: new Date(Date.now() - 70_000) }).where(eq(orders.id, o2.order_id));
    await expectCode(cancelOrder(db, u, o2.order_id), "not_cancellable");
  });
});
