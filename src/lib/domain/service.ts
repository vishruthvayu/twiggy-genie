import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { createHash, randomUUID } from "crypto";
import {
  cartItems,
  carts,
  dishes,
  orderConfirmations,
  orderItems,
  orders,
  restaurants,
  users,
  type DishRow,
  type OrderRow,
  type RestaurantRow,
  type UserRow,
} from "@/lib/db/schema";
import type { Db } from "@/lib/db/client";
import {
  ALLERGEN_KEYS,
  findDishAllergenViolations,
  isDishAllowedForDiet,
  normalizeAllergens,
  type AllergenKey,
} from "@/lib/guardrails";
import {
  CONFIRMATION_TTL_MS,
  HIGH_VALUE_LIMIT,
  LIFECYCLE_SECONDS,
  normalizeCity,
  normalizeDiet,
  type Diet,
} from "./constants";
import { computeEtaMinutes, travelMinutes } from "./eta";
import { DomainError } from "./errors";

// ---------- Helpers ----------

function isOpenNow(r: Pick<RestaurantRow, "isOpen">): boolean {
  return r.isOpen === true;
}

function requireOpen(r: Pick<RestaurantRow, "isOpen"> | undefined | null, restaurantId: string) {
  if (!r) throw new DomainError("not_found", `Restaurant ${restaurantId} not found`);
  if (!isOpenNow(r)) {
    throw new DomainError("restaurant_closed", `Restaurant ${restaurantId} is currently closed and cannot accept orders`);
  }
}

function effectiveDiet(user: UserRow, requested?: unknown): Diet {
  const profile = normalizeDiet(user.diet);
  if (requested === undefined || requested === null || requested === "") return profile;
  const req = normalizeDiet(requested, profile);
  const rank = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 } as const;
  return rank[req] >= rank[profile] ? req : profile;
}

export function computeCartHash(restaurantId: string, items: { dishId: string; quantity: number }[]): string {
  const parts = [...items]
    .sort((a, b) => a.dishId.localeCompare(b.dishId))
    .map((i) => `${i.dishId}:${i.quantity}`);
  return createHash("sha256").update(`${restaurantId}|${parts.join(",")}`).digest("hex");
}

// ---------- Search / Menu ----------

export type SearchInput = {
  cuisine?: string;
  city?: string;
  max_price?: number;
  min_rating?: number;
  max_eta?: number;
  min_spice?: number;
  query?: string;
  include_closed?: boolean;
  limit?: number;
};

const CUISINE_ALIASES: Record<string, string> = {
  dessert: "Desserts",
  desserts: "Desserts",
  sweet: "Desserts",
  sweets: "Desserts",
  chinese: "Chinese",
  biryani: "Biryani",
  "south indian": "South Indian",
  southindian: "South Indian",
  dosa: "South Indian",
  "north indian": "North Indian",
  northindian: "North Indian",
  street: "Street Food",
  "street food": "Street Food",
  seafood: "Seafood",
  healthy: "Healthy",
};

function normalizeCuisine(raw?: string): string | null {
  if (!raw) return null;
  const k = raw.trim().toLowerCase();
  return CUISINE_ALIASES[k] ?? raw.trim();
}

export type DishView = {
  id: string;
  restaurant_id: string;
  name: string;
  description: string;
  price: number;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
  rating: number;
  eta_min: number;
  eligible: boolean;
  blocked_reasons: string[];
};

export function annotateDish(
  dish: DishRow,
  restaurant: Pick<RestaurantRow, "lat" | "lng">,
  user: UserRow,
  requestedDiet?: unknown,
): DishView {
  const diet = effectiveDiet(user, requestedDiet);
  const userAllergens = normalizeAllergens(user.allergens);
  const reasons: string[] = [];
  if (!isDishAllowedForDiet(dish, diet)) reasons.push("diet_blocked");
  const allergenHits = findDishAllergenViolations(dish, userAllergens);
  if (allergenHits.length) reasons.push(`allergen_blocked:${allergenHits.join(",")}`);
  return {
    id: dish.id,
    restaurant_id: dish.restaurantId,
    name: dish.name,
    description: "",
    price: dish.price,
    veg_type: dish.vegType,
    jain_friendly: dish.jainFriendly,
    spice_level: dish.spiceLevel,
    allergens: dish.allergens,
    prep_minutes: dish.prepMinutes,
    rating: dish.rating,
    eta_min: computeEtaMinutes(dish.prepMinutes, restaurant, user),
    eligible: reasons.length === 0,
    blocked_reasons: reasons,
  };
}

export async function searchRestaurants(db: Db, user: UserRow, input: SearchInput) {
  const city = input.city ? normalizeCity(input.city) : normalizeCity(user.city);
  const cuisine = normalizeCuisine(input.cuisine);
  const limit = Math.min(Math.max(Number(input.limit) || 5, 1), 30);
  const rawQuery = (input.query ?? "").toLowerCase();
  // Natural-language hints in free-text query: "spicy" => min_spice 3, "mild/light" => max_spice 2.
  const effectiveMinSpice =
    input.min_spice !== undefined
      ? Number(input.min_spice)
      : /\b(spicy|spice|hot|fiery)\b/.test(rawQuery)
        ? 3
        : undefined;
  // Ignore filler words (meal words, diet/allergen words, negation words) so natural-language
  // queries like "light jain lunch" still return eligible dishes instead of zero results.
  const queryTokens = rawQuery
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2 && ![
      "the", "and", "for", "with", "from", "without", "free", "non", "of", "to", "in", "on", "at", "my", "me", "i", "am",
      "order", "get", "give", "find", "show", "something", "anything", "want", "need", "please", "some", "a", "an",
      "under", "below", "less", "than", "within", "budget", "rupees", "rs", "inr", "max", "around", "about",
      "food", "dish", "dishes", "meal", "lunch", "dinner", "breakfast", "snack", "snacks", "eat", "eating",
      "restaurant", "place", "places", "restaurants", "near", "nearby", "deliver", "delivery", "arrive", "arrives", "minutes", "min", "mins",
      "spicy", "spice", "hot", "fiery", "mild", "light", "nice", "good", "best", "cheap", "cheaper", "fast", "quick", "recommend", "recommended", "whatever",
      "vegetarian", "veg", "vegan", "nonveg", "non-veg", "jain", "eggetarian", "eggless",
      "allergen", "allergens", "allergy", "allergic", "dairy", "milk", "gluten", "soy", "soya", "peanut", "peanuts", "groundnut", "tree", "nut", "nuts", "shellfish", "egg", "eggs",
    ].includes(t));

  const restRows = await db
    .select()
    .from(restaurants)
    .where(eq(restaurants.city, city))
    .orderBy(desc(restaurants.rating));

  const filteredRests = restRows.filter((r) => {
    if (!input.include_closed && !isOpenNow(r)) return false;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine.toLowerCase()) return false;
    if (input.min_rating !== undefined && r.rating < Number(input.min_rating)) return false;
    return true;
  });
  if (!filteredRests.length) return { city, restaurants: [] };

  const ids = filteredRests.map((r) => r.id);
  const dishRows = await db.select().from(dishes).where(inArray(dishes.restaurantId, ids));
  const byRest = new Map<string, DishRow[]>();
  for (const d of dishRows) {
    if (!byRest.has(d.restaurantId)) byRest.set(d.restaurantId, []);
    byRest.get(d.restaurantId)!.push(d);
  }

  const out = [];
  for (const r of filteredRests) {
    const all = byRest.get(r.id) ?? [];
    const annotated = all.map((d) => annotateDish(d, r, user));
    let eligible = annotated.filter((d) => d.eligible);
    if (input.max_price !== undefined) eligible = eligible.filter((d) => d.price <= Number(input.max_price));
    if (input.max_eta !== undefined) eligible = eligible.filter((d) => d.eta_min <= Number(input.max_eta));
    if (effectiveMinSpice !== undefined) eligible = eligible.filter((d) => d.spice_level >= effectiveMinSpice);
    if (/\b(light|mild)\b/.test(rawQuery)) eligible = eligible.filter((d) => d.spice_level <= 2);

    let nameMatch = false;
    if (queryTokens.length) {
      const hayRest = `${r.name} ${r.cuisine}`.toLowerCase();
      const tokenHits = queryTokens.filter((t) => hayRest.includes(t) || eligible.some((d) => d.name.toLowerCase().includes(t)));
      const hayDish = eligible.map((d) => d.name.toLowerCase()).join(" ");
      const dishHits = queryTokens.filter((t) => hayDish.includes(t));
      nameMatch = tokenHits.length > 0 || dishHits.length > 0;
      if (!nameMatch) continue;
    }

    // Apply max_eta to each restaurant's best (minimum) eligible ETA.
    if (!eligible.length && !(queryTokens.length && nameMatch)) continue;
    const bestEta = eligible.length
      ? Math.min(...eligible.map((d) => d.eta_min))
      : computeEtaMinutes(0, r, user);
    if (input.max_eta !== undefined && bestEta > Number(input.max_eta)) {
      if (!eligible.length) continue;
      eligible = eligible.filter((d) => d.eta_min <= Number(input.max_eta));
      if (!eligible.length) continue;
    }
    const finalEta = eligible.length ? Math.min(...eligible.map((d) => d.eta_min)) : bestEta;
    // If the query mentions a dish token, prefer those dishes over other eligible dishes.
    const dishMatched = eligible.filter((d) => queryTokens.some((t) => d.name.toLowerCase().includes(t)));
    if (dishMatched.length) eligible = dishMatched;

    out.push({
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      price_band: r.priceBand,
      open_hours: r.openHours,
      is_open: r.isOpen,
      eta_min: finalEta,
      eligible_dish_count: eligible.length,
      dishes: eligible
        .sort((a, b) => a.price - b.price || b.rating - a.rating)
        .slice(0, 5)
        .map((d) => ({
          id: d.id,
          name: d.name,
          price: d.price,
          veg_type: d.veg_type,
          jain_friendly: d.jain_friendly,
          spice_level: d.spice_level,
          allergens: d.allergens,
          eta_min: d.eta_min,
          prep_minutes: d.prep_minutes,
        })),
    });
  }

  out.sort((a, b) => b.rating - a.rating);
  return { city, restaurants: out.slice(0, limit) };
}

export async function getMenu(db: Db, user: UserRow, restaurantId: string, requestedDiet?: unknown) {
  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const r = rRows[0];
  if (!r) throw new DomainError("not_found", `Restaurant ${restaurantId} not found`);
  const dishRows = await db
    .select()
    .from(dishes)
    .where(eq(dishes.restaurantId, restaurantId))
    .orderBy(asc(dishes.price));
  const menu = dishRows.map((d) => annotateDish(d, r, user, requestedDiet));
  return {
    restaurant: {
      id: r.id,
      name: r.name,
      city: r.city,
      cuisine: r.cuisine,
      description: r.description,
      rating: r.rating,
      price_band: r.priceBand,
      open_hours: r.openHours,
      is_open: r.isOpen,
    },
    dishes: menu,
  };
}

// ---------- Cart ----------

export async function getActiveCart(db: Db, userId: string) {
  const rows = await db
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.status, "active")))
    .limit(1);
  return rows[0] ?? null;
}

export async function getCartView(db: Db, user: UserRow, budgetOverride?: number | null) {
  const cart = await getActiveCart(db, user.id);
  if (!cart) {
    return {
      cart_id: null as string | null,
      restaurant: null,
      items: [] as Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; allergens: string[]; prep_minutes: number }>,
      subtotal: 0,
      delivery_fee: 0,
      tax: 0,
      total: 0,
      eta_min: 0,
      budget: budgetOverride ?? user.budget,
      budget_warning: false,
    };
  }
  const restRows = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1);
  const r = restRows[0];
  const itemRows = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  const dishIds = itemRows.map((i) => i.dishId);
  const dishRows = dishIds.length ? await db.select().from(dishes).where(inArray(dishes.id, dishIds)) : [];
  const dishMap = new Map(dishRows.map((d) => [d.id, d]));
  const items = itemRows
    .map((i) => {
      const d = dishMap.get(i.dishId);
      if (!d) return null;
      return {
        dish_id: d.id,
        name: d.name,
        quantity: i.quantity,
        unit_price: d.price,
        line_total: d.price * i.quantity,
        veg_type: d.vegType,
        jain_friendly: d.jainFriendly,
        allergens: d.allergens,
        prep_minutes: d.prepMinutes,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => a.dish_id.localeCompare(b.dish_id));
  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const maxPrep = items.length ? Math.max(...items.map((i) => i.prep_minutes)) : 0;
  const eta = r ? computeEtaMinutes(maxPrep, r, user) : 0;
  const budget = budgetOverride ?? user.budget;
  return {
    cart_id: cart.id,
    restaurant: r
      ? { id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, is_open: r.isOpen, description: r.description }
      : null,
    items,
    subtotal,
    delivery_fee: 0,
    tax: 0,
    total: subtotal,
    eta_min: eta,
    budget,
    budget_warning: subtotal > budget,
  };
}

export type AddToCartInput = {
  restaurant_id?: string;
  dish_id: string;
  quantity?: number;
  mode?: "add" | "set";
  budget?: number;
};

export async function addToCart(db: Db, user: UserRow, input: AddToCartInput) {
  const mode = input.mode === "set" ? "set" : "add";
  const quantity = input.quantity === undefined ? 1 : Number(input.quantity);
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new DomainError("invalid_input", "quantity must be an integer between 0 and 50");
  }
  if (mode === "add" && quantity === 0) {
    throw new DomainError("invalid_input", "quantity=0 is only allowed with mode='set' to remove an item");
  }
  if (mode === "set" && quantity === 0 && !input.dish_id) {
    throw new DomainError("invalid_input", "dish_id is required to remove an item");
  }
  const dRows = await db.select().from(dishes).where(eq(dishes.id, input.dish_id)).limit(1);
  const dish = dRows[0];
  if (!dish) throw new DomainError("not_found", `Dish ${input.dish_id} not found`);
  if (input.restaurant_id && input.restaurant_id !== dish.restaurantId) {
    throw new DomainError("restaurant_mismatch", `Dish ${dish.id} belongs to restaurant ${dish.restaurantId}, not ${input.restaurant_id}`);
  }
  const restaurantId = dish.restaurantId;
  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, restaurantId)).limit(1);
  const restaurant = rRows[0];
  requireOpen(restaurant, restaurantId);

  // Safety checks always run on the target dish before any mutation.
  if (!isDishAllowedForDiet(dish, normalizeDiet(user.diet))) {
    throw new DomainError("diet_blocked", `Dish "${dish.name}" does not match your ${normalizeDiet(user.diet)} diet`);
  }
  const allergenHits = findDishAllergenViolations(dish, normalizeAllergens(user.allergens));
  if (allergenHits.length) {
    throw new DomainError("allergen_blocked", `Dish "${dish.name}" contains your allergen(s): ${allergenHits.join(", ")}`, {
      allergens: allergenHits,
    });
  }

  let cart = await getActiveCart(db, user.id);
  if (cart && cart.restaurantId !== restaurantId) {
    const existing = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
    if (existing.length > 0) {
      throw new DomainError(
        "restaurant_mismatch",
        `Your cart already has items from another restaurant (${cart.restaurantId}). Remove them before adding from ${restaurantId}.`,
        { cart_restaurant_id: cart.restaurantId },
      );
    }
    // Empty cart may switch restaurants.
    await db.update(carts).set({ restaurantId, updatedAt: new Date() }).where(eq(carts.id, cart.id));
    cart = { ...cart, restaurantId };
  }
  if (!cart) {
    const id = randomUUID();
    await db.insert(carts).values({ id, userId: user.id, restaurantId, status: "active" });
    cart = (await getActiveCart(db, user.id))!;
  }

  const existingRows = await db
    .select()
    .from(cartItems)
    .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)))
    .limit(1);
  const existing = existingRows[0];
  const currentQty = existing?.quantity ?? 0;
  const newQty = mode === "add" ? currentQty + quantity : quantity;

  if (newQty <= 0) {
    if (existing) await db.delete(cartItems).where(eq(cartItems.id, existing.id));
  } else if (existing) {
    await db.update(cartItems).set({ quantity: newQty }).where(eq(cartItems.id, existing.id));
  } else {
    await db.insert(cartItems).values({ id: randomUUID(), cartId: cart.id, dishId: dish.id, quantity: newQty });
  }
  await db.update(carts).set({ updatedAt: new Date() }).where(eq(carts.id, cart.id));

  const view = await getCartView(db, user, input.budget);
  return { ...view, added: { dish_id: dish.id, name: dish.name, quantity: newQty }, mode };
}

// ---------- Preview ----------

export type PreviewInput = { budget?: number };

export async function previewOrder(db: Db, user: UserRow, input: PreviewInput = {}) {
  const cart = await getActiveCart(db, user.id);
  if (!cart) throw new DomainError("missing", "Your cart is empty. Add items before previewing an order.");
  const itemRows = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  if (!itemRows.length) throw new DomainError("missing", "Your cart is empty. Add items before previewing an order.");

  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1);
  const restaurant = rRows[0];
  requireOpen(restaurant, cart.restaurantId);

  const dishRows = await db.select().from(dishes).where(inArray(dishes.id, itemRows.map((i) => i.dishId)));
  const dishMap = new Map(dishRows.map((d) => [d.id, d]));
  const profileDiet = normalizeDiet(user.diet);
  const userAllergens = normalizeAllergens(user.allergens);

  const items: Array<{ dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; prep_minutes: number }> = [];
  for (const item of itemRows) {
    const d = dishMap.get(item.dishId);
    if (!d) throw new DomainError("not_found", `Dish ${item.dishId} no longer exists`);
    if (!isDishAllowedForDiet(d, profileDiet)) {
      throw new DomainError("diet_blocked", `Dish "${d.name}" does not match your ${profileDiet} diet`);
    }
    const hits = findDishAllergenViolations(d, userAllergens);
    if (hits.length) {
      throw new DomainError("allergen_blocked", `Dish "${d.name}" contains your allergen(s): ${hits.join(", ")}`, { allergens: hits });
    }
    items.push({
      dish_id: d.id,
      name: d.name,
      quantity: item.quantity,
      unit_price: d.price,
      line_total: d.price * item.quantity,
      prep_minutes: d.prepMinutes,
    });
  }
  items.sort((a, b) => a.dish_id.localeCompare(b.dish_id));

  const subtotal = items.reduce((s, i) => s + i.line_total, 0);
  const deliveryFee = 0;
  const tax = 0;
  const total = subtotal + deliveryFee + tax;
  const maxPrep = Math.max(...items.map((i) => i.prep_minutes));
  const eta = computeEtaMinutes(maxPrep, restaurant!, user);
  const budget = input.budget !== undefined && Number.isFinite(Number(input.budget)) ? Math.round(Number(input.budget)) : user.budget;

  if (total > budget) {
    throw new DomainError("budget_exceeded", `Order total ₹${total} exceeds your budget of ₹${budget}`, {
      total,
      budget,
      over_by: total - budget,
    });
  }

  const cartHash = computeCartHash(cart.restaurantId, items.map((i) => ({ dishId: i.dish_id, quantity: i.quantity })));
  const confirmationId = randomUUID();
  const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MS);
  await db.insert(orderConfirmations).values({
    id: confirmationId,
    userId: user.id,
    cartId: cart.id,
    cartHash,
    restaurantId: cart.restaurantId,
    subtotal,
    deliveryFee,
    tax,
    total,
    etaMin: eta,
    expiresAt,
  });

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt.toISOString(),
    restaurant: { id: restaurant!.id, name: restaurant!.name, city: restaurant!.city, is_open: restaurant!.isOpen, description: restaurant!.description },
    items,
    subtotal,
    delivery_fee: deliveryFee,
    tax,
    total,
    eta_min: eta,
    budget,
    requires_high_value_confirmation: total > HIGH_VALUE_LIMIT,
    high_value_threshold: HIGH_VALUE_LIMIT,
    cart_hash: cartHash,
  };
}

// ---------- Place ----------

export type PlaceOrderInput = {
  confirmation_id?: string;
  confirm_high_value?: boolean;
  budget?: number;
};

function lifecycleTimes(placedAt: Date, now: Date) {
  const elapsed = Math.max(0, (now.getTime() - placedAt.getTime()) / 1000);
  const at = (s: number) => new Date(placedAt.getTime() + s * 1000);
  return {
    elapsed,
    acceptedAt: elapsed >= LIFECYCLE_SECONDS.ACCEPTED ? at(LIFECYCLE_SECONDS.ACCEPTED) : null,
    preparingAt: elapsed >= LIFECYCLE_SECONDS.PREPARING ? at(LIFECYCLE_SECONDS.PREPARING) : null,
    outForDeliveryAt: elapsed >= LIFECYCLE_SECONDS.OUT_FOR_DELIVERY ? at(LIFECYCLE_SECONDS.OUT_FOR_DELIVERY) : null,
    deliveredAt: elapsed >= LIFECYCLE_SECONDS.DELIVERED ? at(LIFECYCLE_SECONDS.DELIVERED) : null,
  };
}

export function deriveOrderStatus(order: Pick<OrderRow, "placedAt" | "cancelledAt">, now: Date = new Date()): string {
  if (order.cancelledAt) return "CANCELLED";
  const elapsed = (now.getTime() - order.placedAt.getTime()) / 1000;
  if (elapsed >= LIFECYCLE_SECONDS.DELIVERED) return "DELIVERED";
  if (elapsed >= LIFECYCLE_SECONDS.OUT_FOR_DELIVERY) return "OUT_FOR_DELIVERY";
  if (elapsed >= LIFECYCLE_SECONDS.PREPARING) return "PREPARING";
  if (elapsed >= LIFECYCLE_SECONDS.ACCEPTED) return "ACCEPTED";
  return "PLACED";
}

export async function placeOrder(db: Db, user: UserRow, input: PlaceOrderInput) {
  if (!input.confirmation_id || typeof input.confirmation_id !== "string") {
    throw new DomainError("missing", "confirmation_id is required. Call preview_order first.");
  }
  const confRows = await db
    .select()
    .from(orderConfirmations)
    .where(eq(orderConfirmations.id, input.confirmation_id))
    .limit(1);
  const conf = confRows[0];
  // Same not_found for nonexistent and cross-user confirmations: no enumeration leak.
  if (!conf || conf.userId !== user.id) {
    throw new DomainError("not_found", "Confirmation not found for this user");
  }
  const now = new Date();
  if (conf.usedAt) throw new DomainError("reused", "This confirmation has already been used");
  if (conf.expiresAt.getTime() <= now.getTime()) throw new DomainError("expired", "This confirmation has expired. Call preview_order again.");

  const cartRows = await db.select().from(carts).where(eq(carts.id, conf.cartId)).limit(1);
  const cart = cartRows[0];
  if (!cart || cart.userId !== user.id) throw new DomainError("stale_cart", "Cart for this confirmation no longer exists");
  const itemRows = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  if (!itemRows.length) throw new DomainError("stale_cart", "Cart is empty; preview again");
  const currentHash = computeCartHash(cart.restaurantId, itemRows.map((i) => ({ dishId: i.dishId, quantity: i.quantity })));
  if (currentHash !== conf.cartHash || cart.restaurantId !== conf.restaurantId) {
    throw new DomainError("stale_cart", "Cart changed after preview. Call preview_order again for a fresh confirmation.");
  }

  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, cart.restaurantId)).limit(1);
  const restaurant = rRows[0];
  requireOpen(restaurant, cart.restaurantId);

  const dishRows = await db.select().from(dishes).where(inArray(dishes.id, itemRows.map((i) => i.dishId)));
  const dishMap = new Map(dishRows.map((d) => [d.id, d]));
  const profileDiet = normalizeDiet(user.diet);
  const userAllergens = normalizeAllergens(user.allergens);
  const lineItems: Array<{ dishId: string; name: string; unitPrice: number; quantity: number; lineTotal: number }> = [];
  for (const item of itemRows) {
    const d = dishMap.get(item.dishId);
    if (!d) throw new DomainError("stale_cart", `Dish ${item.dishId} no longer exists`);
    if (!isDishAllowedForDiet(d, profileDiet)) {
      throw new DomainError("diet_blocked", `Dish "${d.name}" does not match your ${profileDiet} diet`);
    }
    const hits = findDishAllergenViolations(d, userAllergens);
    if (hits.length) {
      throw new DomainError("allergen_blocked", `Dish "${d.name}" contains your allergen(s): ${hits.join(", ")}`, { allergens: hits });
    }
    lineItems.push({ dishId: d.id, name: d.name, unitPrice: d.price, quantity: item.quantity, lineTotal: d.price * item.quantity });
  }
  lineItems.sort((a, b) => a.dishId.localeCompare(b.dishId));

  // Always recompute totals from DB; never trust the client or the stored confirmation totals alone.
  const subtotal = lineItems.reduce((s, i) => s + i.lineTotal, 0);
  const deliveryFee = 0;
  const tax = 0;
  const total = subtotal + deliveryFee + tax;
  const budget = input.budget !== undefined && Number.isFinite(Number(input.budget)) ? Math.round(Number(input.budget)) : user.budget;
  if (total > budget) {
    throw new DomainError("budget_exceeded", `Order total ₹${total} exceeds your budget of ₹${budget}`, {
      total,
      budget,
      over_by: total - budget,
    });
  }

  if (total > HIGH_VALUE_LIMIT && input.confirm_high_value !== true) {
    // Do NOT consume the confirmation: client may retry with confirm_high_value=true.
    throw new DomainError(
      "high_value_unconfirmed",
      `Order total ₹${total} is above ₹${HIGH_VALUE_LIMIT}. Re-run place_order with confirm_high_value=true after the user explicitly approves.`,
      { total, threshold: HIGH_VALUE_LIMIT, confirmation_id: conf.id },
    );
  }

  const maxPrep = Math.max(...itemRows.map((i) => dishMap.get(i.dishId)?.prepMinutes ?? 0));
  const eta = computeEtaMinutes(maxPrep, restaurant!, user);

  const orderId = randomUUID();
  const placedAt = new Date();
  const result = await db.transaction(async (tx) => {
    // Atomic single-use consume: only one concurrent request can win.
    const consumed = await tx
      .update(orderConfirmations)
      .set({ usedAt: placedAt })
      .where(
        and(
          eq(orderConfirmations.id, conf.id),
          eq(orderConfirmations.userId, user.id),
          sql`${orderConfirmations.usedAt} IS NULL`,
          sql`${orderConfirmations.expiresAt} > NOW()`,
        ),
      )
      .returning();
    if (!consumed.length) {
      const fresh = (await tx.select().from(orderConfirmations).where(eq(orderConfirmations.id, conf.id)).limit(1))[0];
      if (fresh?.usedAt) throw new DomainError("reused", "This confirmation has already been used");
      throw new DomainError("expired", "This confirmation has expired. Call preview_order again.");
    }
    await tx.insert(orders).values({
      id: orderId,
      userId: user.id,
      restaurantId: cart.restaurantId,
      confirmationId: conf.id,
      status: "PLACED",
      subtotal,
      deliveryFee,
      tax,
      total,
      etaMin: eta,
      deliveryAddress: user.address,
      deliveryLat: user.lat,
      deliveryLng: user.lng,
      placedAt,
    });
    for (const li of lineItems) {
      await tx.insert(orderItems).values({
        id: randomUUID(),
        orderId,
        dishId: li.dishId,
        name: li.name,
        unitPrice: li.unitPrice,
        quantity: li.quantity,
        lineTotal: li.lineTotal,
      });
    }
    await tx.update(carts).set({ status: "converted", updatedAt: placedAt }).where(eq(carts.id, cart.id));
    return true;
  });
  void result;

  const order = (await db.select().from(orders).where(eq(orders.id, orderId)).limit(1))[0];
  return orderView(order, lineItems, restaurant, "PLACED");
}

// ---------- Track / Cancel ----------

function orderView(
  order: OrderRow,
  items: Array<{ dishId: string; name: string; unitPrice: number; quantity: number; lineTotal: number }>,
  restaurant: RestaurantRow | undefined,
  status: string,
) {
  const now = new Date();
  const times = lifecycleTimes(order.placedAt, now);
  return {
    order_id: order.id,
    status,
    restaurant: restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, description: restaurant.description } : null,
    items: items.map((i) => ({ dish_id: i.dishId, name: i.name, unit_price: i.unitPrice, quantity: i.quantity, line_total: i.lineTotal })),
    subtotal: order.subtotal,
    delivery_fee: order.deliveryFee,
    tax: order.tax,
    total: order.total,
    eta_min: order.etaMin,
    delivery_address: order.deliveryAddress,
    placed_at: order.placedAt.toISOString(),
    accepted_at: times.acceptedAt?.toISOString() ?? null,
    preparing_at: times.preparingAt?.toISOString() ?? null,
    out_for_delivery_at: times.outForDeliveryAt?.toISOString() ?? null,
    delivered_at: times.deliveredAt?.toISOString() ?? null,
    cancelled_at: order.cancelledAt?.toISOString() ?? null,
    cancellable: !order.cancelledAt && (status === "PLACED" || status === "ACCEPTED"),
  };
}

async function loadOwnedOrder(db: Db, userId: string, orderId: string) {
  const rows = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  const order = rows[0];
  if (!order || order.userId !== userId) {
    throw new DomainError("not_found", "Order not found for this user");
  }
  return order;
}

export async function trackOrder(db: Db, user: UserRow, orderId: string) {
  const order = await loadOwnedOrder(db, user.id, orderId);
  const now = new Date();
  const status = deriveOrderStatus(order, now);
  const times = lifecycleTimes(order.placedAt, now);
  // Lazily persist milestone timestamps derived purely from placed_at.
  const patch: Partial<OrderRow> = {};
  if (times.acceptedAt && !order.acceptedAt) patch.acceptedAt = times.acceptedAt;
  if (times.preparingAt && !order.preparingAt) patch.preparingAt = times.preparingAt;
  if (times.outForDeliveryAt && !order.outForDeliveryAt) patch.outForDeliveryAt = times.outForDeliveryAt;
  if (times.deliveredAt && !order.deliveredAt) patch.deliveredAt = times.deliveredAt;
  if (Object.keys(patch).length) {
    await db.update(orders).set(patch).where(eq(orders.id, order.id));
  }
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, order.restaurantId)).limit(1);
  return orderView(order, items, rRows[0], status);
}

export async function cancelOrder(db: Db, user: UserRow, orderId: string) {
  const order = await loadOwnedOrder(db, user.id, orderId);
  const now = new Date();
  const status = deriveOrderStatus(order, now);
  if (status === "CANCELLED") {
    throw new DomainError("not_cancellable", "Order is already cancelled");
  }
  if (status !== "PLACED" && status !== "ACCEPTED") {
    throw new DomainError("not_cancellable", `Order is ${status} and can no longer be cancelled`);
  }
  await db.update(orders).set({ cancelledAt: now, status: "CANCELLED" }).where(eq(orders.id, order.id));
  const items = await db.select().from(orderItems).where(eq(orderItems.orderId, order.id));
  const rRows = await db.select().from(restaurants).where(eq(restaurants.id, order.restaurantId)).limit(1);
  const updated = { ...order, cancelledAt: now };
  return orderView(updated, items, rRows[0], "CANCELLED");
}

// ---------- Profile ----------

export async function updateProfile(
  db: Db,
  userId: string,
  patch: { name?: string; city?: string; address?: string; diet?: string; allergens?: unknown; budget?: number },
) {
  const rows = await db.select().from(users).where(eq(users.id, userId)).limit(1);
  const u = rows[0];
  if (!u) throw new DomainError("not_found", "User not found");
  const updates: Partial<UserRow> = {};
  if (patch.name !== undefined) updates.name = String(patch.name).trim() || u.name;
  if (patch.city !== undefined) {
    const city = normalizeCity(patch.city);
    updates.city = city;
    if (!patch.address) {
      const { CITY_CENTERS } = await import("./constants");
      updates.lat = CITY_CENTERS[city].lat;
      updates.lng = CITY_CENTERS[city].lng;
    }
  }
  if (patch.address !== undefined) updates.address = String(patch.address).trim() || u.address;
  if (patch.diet !== undefined) updates.diet = normalizeDiet(patch.diet, normalizeDiet(u.diet));
  if (patch.allergens !== undefined) updates.allergens = normalizeAllergens(patch.allergens);
  if (patch.budget !== undefined && Number.isFinite(Number(patch.budget))) updates.budget = Math.max(1, Math.round(Number(patch.budget)));
  if (Object.keys(updates).length) await db.update(users).set(updates).where(eq(users.id, userId));
  return (await db.select().from(users).where(eq(users.id, userId)).limit(1))[0];
}

// ---------- Conversation context helpers (DB-backed, no client trust) ----------

export async function getPendingConfirmation(db: Db, user: UserRow) {
  const cart = await getActiveCart(db, user.id);
  if (!cart) return null;
  const confRows = await db
    .select()
    .from(orderConfirmations)
    .where(
      and(
        eq(orderConfirmations.userId, user.id),
        sql`${orderConfirmations.usedAt} IS NULL`,
        sql`${orderConfirmations.expiresAt} > NOW()`,
      ),
    )
    .orderBy(desc(orderConfirmations.createdAt))
    .limit(3);
  const items = await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  if (!items.length) return null;
  const hash = computeCartHash(cart.restaurantId, items.map((i) => ({ dishId: i.dishId, quantity: i.quantity })));
  const match = confRows.find((c) => c.cartHash === hash && c.cartId === cart.id);
  if (!match) return null;
  return match;
}

export async function getLatestOrderForUser(db: Db, user: UserRow) {
  const rows = await db
    .select()
    .from(orders)
    .where(eq(orders.userId, user.id))
    .orderBy(desc(orders.placedAt))
    .limit(1);
  return rows[0] ?? null;
}
