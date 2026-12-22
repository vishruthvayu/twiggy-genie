// Compact MCP tool outputs before they are sent back to an LLM.
// Keeps only decision-relevant fields so token usage stays small (important on free tiers),
// while preserving the [UNTRUSTED_MENU_DATA] fences produced at the /mcp boundary.
import { fenceUntrusted } from "../guardrails/sanitize";

type AnyObj = Record<string, any>;

function keepFence(s: unknown, maxLen = 120): string {
  return fenceUntrusted(s, maxLen);
}

function compactDish(d: AnyObj) {
  return {
    id: d.id,
    name: keepFence(d.name, 120),
    price: d.price,
    veg_type: d.veg_type,
    jain_friendly: d.jain_friendly,
    spice_level: d.spice_level,
    allergens: d.allergens,
    eta_min: d.eta_min,
    eligible: d.eligible,
  };
}

function compactRestaurant(r: AnyObj, withDishes = true) {
  const out: AnyObj = {
    id: r.id,
    name: keepFence(r.name, 120),
    city: r.city,
    cuisine: r.cuisine,
    rating: r.rating,
    is_open: r.is_open,
    eta_min: r.eta_min,
  };
  const desc = String(r.description ?? "").trim();
  if (desc.replace(/\[\/?UNTRUSTED_MENU_DATA\]/gi, "").trim()) out.description = keepFence(desc, 140);
  if (withDishes && Array.isArray(r.dishes)) out.dishes = r.dishes.slice(0, 3).map(compactDish);
  return out;
}

function compactItems(items: AnyObj[] | undefined) {
  return (items ?? []).map((i) => ({
    dish_id: i.dish_id,
    name: keepFence(i.name, 120),
    quantity: i.quantity,
    unit_price: i.unit_price,
    line_total: i.line_total,
    allergens: i.allergens,
    veg_type: i.veg_type,
    jain_friendly: i.jain_friendly,
  }));
}

/** Return a smaller JSON value for the model; unknown tools pass through unchanged. */
export function compactForModel(toolName: string, result: unknown): unknown {
  if (!result || typeof result !== "object") return result;
  const r = result as AnyObj;
  if (r.error || r.code) return result;
  switch (toolName) {
    case "search_restaurants":
      return { city: r.city, restaurants: (r.restaurants ?? []).slice(0, 3).map((x: AnyObj) => compactRestaurant(x, true)) };
    case "get_menu": {
      const dishes = (r.dishes ?? []).filter((d: AnyObj) => d.eligible !== false).map(compactDish);
      return {
        restaurant: compactRestaurant({ ...r.restaurant, dishes: [] }, false),
        eligible_dishes: dishes.slice(0, 8),
        total_eligible: dishes.length,
        note: dishes.length === 0 ? "No eligible dishes for this user's diet/allergens." : undefined,
      };
    }
    case "add_to_cart":
    case "view_cart":
      return {
        cart_id: r.cart_id,
        restaurant: r.restaurant ? compactRestaurant(r.restaurant, false) : null,
        items: compactItems(r.items),
        total: r.total,
        eta_min: r.eta_min,
        budget: r.budget,
        budget_warning: r.budget_warning,
        added: r.added ? { ...r.added, name: keepFence(r.added.name, 120) } : undefined,
      };
    case "preview_order":
      return {
        confirmation_id: r.confirmation_id,
        expires_at: r.expires_at,
        restaurant: r.restaurant ? compactRestaurant(r.restaurant, false) : null,
        items: compactItems(r.items),
        subtotal: r.subtotal,
        total: r.total,
        eta_min: r.eta_min,
        budget: r.budget,
        requires_high_value_confirmation: r.requires_high_value_confirmation,
        high_value_threshold: r.high_value_threshold,
      };
    case "place_order":
    case "track_order":
    case "cancel_order":
      return {
        order_id: r.order_id,
        status: r.status,
        restaurant: r.restaurant ? compactRestaurant(r.restaurant, false) : null,
        items: compactItems(r.items),
        total: r.total,
        eta_min: r.eta_min,
        placed_at: r.placed_at,
        cancellable: r.cancellable,
      };
    default:
      return result;
  }
}
