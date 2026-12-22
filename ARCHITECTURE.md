# Architecture

## System diagram

```mermaid
flowchart LR
  User[Customer] --> Web[Genie web app]
  Web --> Agent[Genie agent]
  Agent --> MCPClient[MCP client]
  MCPClient --> MCP[MCP server /mcp]
  External[MCP clients] --> MCP
  APIClients[REST clients and eval runner] --> REST[Commerce API]
  MCP --> Domain[Shared commerce and safety services]
  REST --> Domain
  Domain --> DB[(PostgreSQL)]
  Seed[Restaurants, dishes, sample intents] --> DB
```

Genie's `/api/chat` route opens an MCP `Client` over `StreamableHTTPClientTransport` against the app's own `/mcp` URL, forwarding the user's raw session token as `Authorization: Bearer <raw>`. Tools are built dynamically from `client.listTools()`. There is no separate ordering path.

## Request flow

```
Browser cookie (HttpOnly, raw token)
        │
        ▼
POST /api/chat ──► MCP Client ──► POST /mcp ──► authenticateBearer (SHA-256 lookup) ──► buildMcpServer(db, user)
        ▲                                          │
        │ SSE: text / tool_call / tool_result      ▼
        └──────────────────────────────── shared domain service (lib/domain/service.ts)
                                                   │
                                                   ▼
                                              PostgreSQL (Neon / PGlite)
```

REST routes (`/api/me`, `/api/cart`, `/api/orders`) are thin adapters over the same domain service. `/api/eval/token` creates a fresh user + token directly.

## Data model

| Table | Purpose | Key constraints |
|---|---|---|
| `users` | Profile: city, address, lat/lng, diet, allergens, budget | `email` unique |
| `auth_tokens` | Session/eval tokens | `token_hash` unique; stores SHA-256 hash only; `expires_at` |
| `restaurants` | Seeded catalogue | `id` text (`R001`…); `is_open` |
| `dishes` | Seeded menu | `id` text (`D0001`…); `restaurant_id` FK; `veg_type`, `jain_friendly`, `allergens text[]`, `price`, `prep_minutes` |
| `carts` | Active/historical cart | partial unique index `(user_id) WHERE status='active'` |
| `cart_items` | Lines | unique `(cart_id, dish_id)`; `quantity > 0` check |
| `order_confirmations` | Preview snapshots | `cart_hash`, totals, `expires_at`, `used_at`; index `(user_id, expires_at)` |
| `orders` | Placed orders | `confirmation_id` unique FK; `placed_at` + milestone timestamps; `cancelled_at` |
| `order_items` | Snapshot of ordered lines | `name`, `unit_price`, `line_total` |

All money is integer rupees. Totals are always recomputed from current DB dish prices and fees at preview and again at place; client-supplied prices are never accepted.

## Key mechanisms

### Confirmation lifecycle (code-owned)
`preview_order` recomputes the cart, validates open/diet/allergen/budget, hashes `restaurant_id + sorted dish_id:quantity`, inserts an `order_confirmations` row expiring in 10 minutes, and returns its id. `place_order`:
1. Loads the confirmation by id and requires `userId === user.id` (else `not_found`).
2. Checks `usedAt` → `reused`, `expiresAt <= now` → `expired`.
3. Recomputes the current cart hash and requires it to equal `conf.cartHash` → else `stale_cart`.
4. Re-validates open restaurant, diet, allergens, recomputed totals and budget.
5. If `total > 2000` and `confirm_high_value !== true`, throws `high_value_unconfirmed` **before** consuming.
6. In a DB transaction, atomically consumes:
   `UPDATE order_confirmations SET used_at=NOW() WHERE id=$1 AND user_id=$2 AND used_at IS NULL AND expires_at>NOW() RETURNING *`
   If no row is returned, re-reads and throws `reused` or `expired`.
7. Inserts the order + items and marks the cart `converted`.

### Order lifecycle (restart-safe)
No `setTimeout` or in-memory timers. Status is a pure function of `placed_at` and `now`:
`PLACED` → `ACCEPTED` (+10s) → `PREPARING` (+60s) → `OUT_FOR_DELIVERY` (+90s) → `DELIVERED` (+120s); `cancelled_at` overrides to `CANCELLED`. `track_order` lazily persists reached milestones. Cancellation allowed only while derived status is `PLACED` or `ACCEPTED`. G3's SSE route polls the DB every 2s and emits only status changes.

### Safety engine
- `src/lib/guardrails/index.ts`: allergen canonicalization (English + Indian aliases), word-boundary scanning with prefix/suffix negation and clause-break resets, diet hierarchy `jain > veg > eggetarian > nonveg`.
- `src/lib/guardrails/sanitize.ts`: strips control chars, neutralizes role/system markers, closing fence tags, and instruction-like phrases; wraps untrusted text in `[UNTRUSTED_MENU_DATA]…[/UNTRUSTED_MENU_DATA]` **only at the `/mcp` output boundary**. REST/UI routes (`/api/cart`, `/api/orders`) return plain menu text; `/api/chat` re-fences preference-memory text before placing it in the LLM prompt.
- `src/lib/domain/service.ts`: the only place that mutates carts/orders; enforces all rules on every path.
- `/api/chat` uses `getDb()` only for read-only conversation context (`getPendingConfirmation`, `getLatestOrderForUser`); every catalogue, cart, preview, order, track and cancel action still goes through the live `/mcp` client.

### Stateless MCP
`POST /mcp` builds a fresh `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })` per request. Bearer auth is checked before the transport runs. `OPTIONS` returns 204 with CORS headers; `GET`/`DELETE` return 405 JSON-RPC errors. No server-side session state is needed, so serverless cold starts cannot drop sessions.

## Trade-offs

| Decision | Why | Cost |
|---|---|---|
| Next.js single repo (REST + MCP + UI) | One deploy, shared types, simplest for solo build | Mixed runtime; Node serverless limits (60s) |
| Stateless MCP per request | Cold-start safe; no sticky sessions; trivial auth | Re-registers tools each request (negligible) |
| Code-owned confirmations in DB | Cannot be bypassed by any client or prompt; auditable | Extra DB round-trip; 10-min expiry UX |
| Totals recomputed at preview/place | Client or stored values can never inflate/underpay | Slightly more DB reads |
| DB-timestamp lifecycle | Survives restarts/serverless; deterministic for tests | Demo needs 2 minutes for full delivery (fast enough) |
| `add_to_cart` `mode:"add"|"set"` | Keeps standard additive semantics for external clients while enabling exact edits | One extra parameter |
| Budget warn on add, enforce on preview/place | Allows building/swapping carts before validation; clear failure point | Two-phase UX |
| Groq + OpenRouter/Gemini swap via env | Free tier limits can't take the live link down | Prompt kept provider-neutral |
| DB-free `/api/health` | Uptime pings never burn Neon compute | Health doesn't verify DB (seed script covers that) |
| Fenced untrusted text in MCP output | Defense-in-depth against injected descriptions; code checks remain final authority | Slight output verbosity |
| Hinglish via prompt/toggle | Zero new backend or latency risk | Quality depends on model |
