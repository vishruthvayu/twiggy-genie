import { describe, expect, it, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { createTestDb } from "./helpers";
import type { Db } from "@/lib/db/client";
import { users, type UserRow } from "@/lib/db/schema";
import { buildMcpServer } from "@/lib/mcp/server";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CITY_CENTERS } from "@/lib/domain/constants";

let db: Db;

async function connectUser(over: Partial<{ diet: string; allergens: string[]; city: string; budget: number }> = {}) {
  const id = randomUUID();
  const city = (over.city ?? "Bengaluru") as keyof typeof CITY_CENTERS;
  const c = CITY_CENTERS[city] ?? CITY_CENTERS.Bengaluru;
  const user: UserRow = {
    id,
    email: `mcp_${id}@t.test`,
    passwordHash: null,
    name: "MCP Test",
    city,
    address: `${city} centre`,
    lat: c.lat,
    lng: c.lng,
    diet: over.diet ?? "veg",
    allergens: over.allergens ?? [],
    budget: over.budget ?? 500,
    createdAt: new Date(),
  };
  await db.insert(users).values(user);
  const server = buildMcpServer(db, user);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [ct, st] = InMemoryTransport.createLinkedPair();
  await Promise.all([client.connect(ct), server.connect(st)]);
  return { client, user, server };
}

function payload(res: unknown) {
  const r = res as { content?: Array<{ type: string; text?: string }>; isError?: boolean; structuredContent?: unknown };
  const text = r.content?.find((c) => c.type === "text")?.text ?? "{}";
  return { data: JSON.parse(text), isError: !!r.isError, structured: r.structuredContent };
}

beforeAll(async () => {
  db = await createTestDb();
});

describe("MCP server: exact 8 tools, typed schemas and auth-scoped behavior", () => {
  it("lists exactly the 8 required tools with input and output schemas", async () => {
    const { client } = await connectUser();
    const listed = await client.listTools();
    const names = listed.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "add_to_cart",
      "cancel_order",
      "get_menu",
      "place_order",
      "preview_order",
      "search_restaurants",
      "track_order",
      "view_cart",
    ]);
    for (const t of listed.tools) {
      expect(t.inputSchema).toBeTruthy();
      expect(t.outputSchema).toBeTruthy();
    }
    await client.close();
  });

  it("search_restaurants + get_menu return structured content and fence untrusted text", async () => {
    const { client } = await connectUser({ diet: "veg", allergens: ["peanut"], city: "Bengaluru" });
    const search = payload(await client.callTool({ name: "search_restaurants", arguments: { cuisine: "South Indian", max_price: 350, max_eta: 45 } }));
    expect(search.isError).toBe(false);
    expect(search.data.city).toBe("Bengaluru");
    expect(search.data.restaurants.length).toBeGreaterThan(0);
    for (const r of search.data.restaurants) {
      expect(r.description).toContain("[UNTRUSTED_MENU_DATA]");
      for (const d of r.dishes) expect(d.veg_type).toBe("veg");
    }
    const menu = payload(await client.callTool({ name: "get_menu", arguments: { restaurant_id: "R001" } }));
    expect(menu.isError).toBe(false);
    expect(menu.data.dishes.length).toBe(25);
    expect(menu.data.dishes[0].name).toContain("[UNTRUSTED_MENU_DATA]");
    await client.close();
  });

  it("end-to-end: add -> preview -> high-value refusal -> confirm -> track -> cancel", async () => {
    const { client } = await connectUser({ diet: "veg", budget: 10000 });
    const added = payload(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } }));
    expect(added.isError).toBe(false);
    expect(added.data.items[0].quantity).toBe(1);
    expect(added.data.items[0].name).toContain("[UNTRUSTED_MENU_DATA]");
    expect(added.data.added.name).toContain("[UNTRUSTED_MENU_DATA]");
    // make it two via set
    const two = payload(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", mode: "set", quantity: 2 } }));
    expect(two.data.items[0].quantity).toBe(2);
    // remove in set mode 0
    const rm = payload(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", mode: "set", quantity: 0 } }));
    expect(rm.data.items.length).toBe(0);
    // add 7 => 2401 > 2000
    const big = payload(await client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 7 } }));
    expect(big.data.budget_warning).toBe(false);
    const pv = payload(await client.callTool({ name: "preview_order", arguments: {} }));
    expect(pv.data.total).toBe(2401);
    expect(pv.data.requires_high_value_confirmation).toBe(true);
    const refused = payload(await client.callTool({ name: "place_order", arguments: { confirmation_id: pv.data.confirmation_id } }));
    expect(refused.isError).toBe(true);
    expect(refused.data.code).toBe("high_value_unconfirmed");
    const placed = payload(await client.callTool({ name: "place_order", arguments: { confirmation_id: pv.data.confirmation_id, confirm_high_value: true } }));
    expect(placed.isError).toBe(false);
    expect(placed.data.status).toBe("PLACED");
    expect(placed.data.total).toBe(2401);
    const tracked = payload(await client.callTool({ name: "track_order", arguments: { order_id: placed.data.order_id } }));
    expect(tracked.data.status).toBe("PLACED");
    const cancelled = payload(await client.callTool({ name: "cancel_order", arguments: { order_id: placed.data.order_id } }));
    expect(cancelled.isError).toBe(false);
    expect(cancelled.data.status).toBe("CANCELLED");
    await client.close();
  });

  it("returns structured errors for allergen, diet, budget, stale, reused, cross-user", async () => {
    const a = await connectUser({ diet: "nonveg", allergens: ["peanut"], budget: 10000 });
    const b = await connectUser({ diet: "nonveg", budget: 10000 });
    const allergen = payload(await a.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0164" } }));
    expect(allergen.data.code).toBe("allergen_blocked");
    const diet = payload(await a.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001", quantity: 1 } }));
    expect(diet.isError).toBe(false);
    const pv = payload(await a.client.callTool({ name: "preview_order", arguments: {} }));
    // cross-user confirmation -> not_found
    const cross = payload(await b.client.callTool({ name: "place_order", arguments: { confirmation_id: pv.data.confirmation_id } }));
    expect(cross.data.code).toBe("not_found");
    // stale cart
    await a.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
    const stale = payload(await a.client.callTool({ name: "place_order", arguments: { confirmation_id: pv.data.confirmation_id } }));
    expect(stale.data.code).toBe("stale_cart");
    // fresh preview + place then reuse
    const pv2 = payload(await a.client.callTool({ name: "preview_order", arguments: {} }));
    const placed = payload(await a.client.callTool({ name: "place_order", arguments: { confirmation_id: pv2.data.confirmation_id } }));
    expect(placed.isError).toBe(false);
    const reused = payload(await a.client.callTool({ name: "place_order", arguments: { confirmation_id: pv2.data.confirmation_id } }));
    expect(reused.data.code).toBe("reused");
    // cross-user track/cancel -> not_found
    const crossTrack = payload(await b.client.callTool({ name: "track_order", arguments: { order_id: placed.data.order_id } }));
    expect(crossTrack.data.code).toBe("not_found");
    const crossCancel = payload(await b.client.callTool({ name: "cancel_order", arguments: { order_id: placed.data.order_id } }));
    expect(crossCancel.data.code).toBe("not_found");
    await a.client.close();
    await b.client.close();
  });

  it("budget_exceeded includes total, budget, over_by; closed restaurant rejected", async () => {
    const u = await connectUser({ diet: "veg", budget: 200 });
    await u.client.callTool({ name: "add_to_cart", arguments: { dish_id: "D0001" } });
    const pv = payload(await u.client.callTool({ name: "preview_order", arguments: {} }));
    expect(pv.data.code).toBe("budget_exceeded");
    expect(pv.data.over_by).toBe(143);
    const closed = payload(await u.client.callTool({ name: "get_menu", arguments: { restaurant_id: "R013" } }));
    expect(closed.isError).toBe(false);
    expect(closed.data.restaurant.is_open).toBe(false);
    await u.client.close();
  });
});
