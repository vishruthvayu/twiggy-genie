import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { Db } from "@/lib/db/client";
import type { UserRow } from "@/lib/db/schema";
import {
  addToCart,
  cancelOrder,
  getCartView,
  getMenu,
  placeOrder,
  previewOrder,
  searchRestaurants,
  trackOrder,
} from "@/lib/domain/service";
import { DomainError } from "@/lib/domain/errors";
import { fenceUntrusted } from "@/lib/guardrails/sanitize";
import {
  addToCartInput,
  addToCartOutput,
  cancelOrderInput,
  cancelOrderOutput,
  getMenuInput,
  getMenuOutput,
  orderOutput,
  placeOrderInput,
  previewOrderInput,
  previewOrderOutput,
  searchRestaurantsInput,
  searchRestaurantsOutput,
  TOOL_DESCRIPTIONS,
  trackOrderInput,
  viewCartInput,
  viewCartOutput,
} from "./schemas";

function toolOk(structured: Record<string, unknown>) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structured) }],
    structuredContent: structured,
  };
}

function toolError(err: unknown) {
  if (err instanceof DomainError) {
    return {
      content: [{ type: "text" as const, text: JSON.stringify(err.toPayload()) }],
      isError: true,
    };
  }
  // Never leak stack traces or internals.
  const message = err instanceof Error ? err.message : "Unexpected error";
  return {
    content: [{ type: "text" as const, text: JSON.stringify({ code: "internal_error", message }) }],
    isError: true,
  };
}

function sanitizeSearchResult(result: Awaited<ReturnType<typeof searchRestaurants>>) {
  return {
    city: result.city,
    restaurants: result.restaurants.map((r) => ({
      ...r,
      name: fenceUntrusted(r.name, 120),
      description: fenceUntrusted(r.description, 300),
      dishes: r.dishes.map((d) => ({ ...d, name: fenceUntrusted(d.name, 120) })),
    })),
  };
}

function sanitizeMenu(result: Awaited<ReturnType<typeof getMenu>>) {
  return {
    restaurant: {
      ...result.restaurant,
      name: fenceUntrusted(result.restaurant.name, 120),
      description: fenceUntrusted(result.restaurant.description, 300),
    },
    dishes: result.dishes.map((d) => ({ ...d, name: fenceUntrusted(d.name, 120) })),
  };
}

function sanitizeCart<T extends { restaurant: { name: string; description: string } | null; items: Array<{ name: string }> }>(cart: T): T {
  const added = (cart as { added?: { name?: string } }).added;
  return {
    ...cart,
    ...(added ? { added: { ...added, name: fenceUntrusted(added.name, 120) } } : {}),
    restaurant: cart.restaurant
      ? {
          ...cart.restaurant,
          name: fenceUntrusted(cart.restaurant.name, 120),
          description: fenceUntrusted(cart.restaurant.description, 300),
        }
      : null,
    items: cart.items.map((i) => ({ ...i, name: fenceUntrusted(i.name, 120) })),
  } as T;
}

function sanitizePreview(result: Awaited<ReturnType<typeof previewOrder>>) {
  return {
    ...result,
    restaurant: {
      ...result.restaurant,
      name: fenceUntrusted(result.restaurant.name, 120),
      description: fenceUntrusted(result.restaurant.description, 300),
    },
    items: result.items.map((i) => ({ ...i, name: fenceUntrusted(i.name, 120) })),
  };
}

function sanitizeOrder<T extends { restaurant: { name: string; description: string } | null; items: Array<{ name: string }> }>(order: T): T {
  return {
    ...order,
    restaurant: order.restaurant
      ? {
          ...order.restaurant,
          name: fenceUntrusted(order.restaurant.name, 120),
          description: fenceUntrusted(order.restaurant.description, 300),
        }
      : null,
    items: order.items.map((i) => ({ ...i, name: fenceUntrusted(i.name, 120) })),
  };
}

/** Build a fresh MCP server bound to the authenticated user and DB. */
export function buildMcpServer(db: Db, user: UserRow): McpServer {
  const server = new McpServer({ name: "twiggy-mcp", version: "1.0.0" });

  server.registerTool(
    "search_restaurants",
    {
      description: TOOL_DESCRIPTIONS.search_restaurants,
      inputSchema: searchRestaurantsInput,
      outputSchema: searchRestaurantsOutput,
    },
    async (args) => {
      try {
        const out = await searchRestaurants(db, user, args);
        return toolOk(sanitizeSearchResult(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "get_menu",
    {
      description: TOOL_DESCRIPTIONS.get_menu,
      inputSchema: getMenuInput,
      outputSchema: getMenuOutput,
    },
    async (args) => {
      try {
        const out = await getMenu(db, user, args.restaurant_id, args.diet);
        return toolOk(sanitizeMenu(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "add_to_cart",
    {
      description: TOOL_DESCRIPTIONS.add_to_cart,
      inputSchema: addToCartInput,
      outputSchema: addToCartOutput,
    },
    async (args) => {
      try {
        const out = await addToCart(db, user, args);
        return toolOk(sanitizeCart(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "view_cart",
    {
      description: TOOL_DESCRIPTIONS.view_cart,
      inputSchema: viewCartInput,
      outputSchema: viewCartOutput,
    },
    async (args) => {
      try {
        const out = await getCartView(db, user, args.budget);
        return toolOk(sanitizeCart(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "preview_order",
    {
      description: TOOL_DESCRIPTIONS.preview_order,
      inputSchema: previewOrderInput,
      outputSchema: previewOrderOutput,
    },
    async (args) => {
      try {
        const out = await previewOrder(db, user, args);
        return toolOk(sanitizePreview(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "place_order",
    {
      description: TOOL_DESCRIPTIONS.place_order,
      inputSchema: placeOrderInput,
      outputSchema: orderOutput,
    },
    async (args) => {
      try {
        const out = await placeOrder(db, user, args);
        return toolOk(sanitizeOrder(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "track_order",
    {
      description: TOOL_DESCRIPTIONS.track_order,
      inputSchema: trackOrderInput,
      outputSchema: orderOutput,
    },
    async (args) => {
      try {
        const out = await trackOrder(db, user, args.order_id);
        return toolOk(sanitizeOrder(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      description: TOOL_DESCRIPTIONS.cancel_order,
      inputSchema: cancelOrderInput,
      outputSchema: cancelOrderOutput,
    },
    async (args) => {
      try {
        const out = await cancelOrder(db, user, args.order_id);
        return toolOk(sanitizeOrder(out));
      } catch (e) {
        return toolError(e);
      }
    },
  );

  return server;
}

export { z };
