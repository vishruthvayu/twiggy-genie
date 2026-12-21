# Twiggy Genie

Twiggy Genie is a food-ordering stack for India (6 cities, 120 restaurants, 3,000 dishes) with three connected pieces:

1. **Commerce backend** — Next.js App Router API routes + shared domain/safety service layer over Postgres (Drizzle ORM).
2. **Remote MCP server** — stateless Streamable HTTP at `POST /mcp`, per-user Bearer auth, exposing the exact 8 required tools with typed input/output schemas.
3. **Genie web app** — streaming chat with a collapsible tool-call trace, live cart panel, live order tracking, preference memory, and Hinglish mode. Genie calls the same live `/mcp` endpoint via the official MCP client — no backdoor path.

Safety, pricing, ETA, closed-restaurant rules and order confirmation are enforced in **code**, not prompts, so every client (Genie, MCP Inspector, hidden tests) gets identical behavior.

## Features

| Requirement | Status |
|---|---|
| M1 Auth & profile (signup/login, address, diet incl. eggetarian, allergens, budget, per-user isolation) | ✅ |
| M2 Commerce API (filters, ETA = prep + distance travel, carts, DB-derived lifecycle, closed restaurants) | ✅ |
| M3 MCP server (`/mcp`, Bearer auth, typed schemas, confirmation flow, Inspector-compatible) | ✅ |
| M4 Genie agent (same MCP tools, multi-turn edits, ≤1 clarifying question, preview + "yes") | ✅ |
| M5 Guardrails in code (diet hierarchy, alias/negation-safe allergens, budget, >₹2,000 confirmation, injection fencing) | ✅ |
| M6 Evals (40 supplied intents + 15 adversarial cases, metrics in `evals/results/latest.json`) | ✅ script ready |
| G1 Streaming replies + readable tool trace | ✅ |
| G2 Preference memory ("your usual from …?") | ✅ |
| G3 Live order tracking via SSE (DB-derived) | ✅ |
| Bonus: Hinglish toggle | ✅ |
| Bonus: Time-of-day suggestions | ✅ |

## Stack

- Next.js 15 (App Router, TypeScript, Node runtime)
- Neon Postgres (free) + Drizzle ORM + `postgres-js`; PGlite for offline tests and local dev
- `@modelcontextprotocol/sdk` (stateless `WebStandardStreamableHTTPServerTransport`, `enableJsonResponse: true`)
- Vercel AI SDK `streamText` + `@ai-sdk/openai-compatible` — `.env`-swappable `LLM_PROVIDER`/`LLM_MODEL` (Groq / OpenRouter / Gemini)
- Vitest + PGlite unit/domain/MCP tests

## Setup

```bash
npm install
cp .env.example .env   # fill DATABASE_URL and an LLM key for Genie/evals
npm run seed           # creates tables + seeds 120 restaurants, 3,000 dishes, demo user
npm run dev            # http://localhost:3000
```

`npm run seed` is idempotent (truncates and reseeds). For local-only work you can set `DATABASE_URL=pglite://./.data/pglite` (create `.data/` first) instead of Neon.

### `.env.example`

```
DATABASE_URL=postgresql://user:pass@host/db?sslmode=require
APP_URL=http://localhost:3000
LLM_PROVIDER=groq
LLM_MODEL=openai/gpt-oss-120b
GROQ_API_KEY=
# OPENROUTER_API_KEY=
# GEMINI_API_KEY=
EVAL_MAX_USD=2
```

## Test logins

- `demo@twiggy.test` / `demo1234` (created by `npm run seed`; veg, peanut allergy, Bengaluru, ₹500)
- Or sign up at `/signup`.

## Getting a test token & connecting an MCP client

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bangalore","budget":500}'
# → {"token":"..."}
```

- Missing/variant fields are handled: city aliases (`Bangalore`→`Bengaluru`, `Bombay`→`Mumbai`, etc.), diet variants (`non-veg`, `Jain`), defaults (`veg`, budget 500, city-center coordinates for all 6 cities). Never `400`/`NaN`.
- Each call creates a fresh isolated user with a unique id/email.
- **MCP Inspector**: Transport = Streamable HTTP, URL = `https://<your-app>/mcp`, header `Authorization: Bearer <token>`.
- **curl smoke test**:

```bash
curl -X POST https://<your-app>/mcp \
  -H "Authorization: Bearer <token>" \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list","params":{}}'
```

## MCP tools

`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

Key semantics:

- `add_to_cart` supports `mode: "add" | "set"` (default `"add"`). `mode:"set", quantity:0` removes a line. `add` increments, keeping standard additive behavior for external clients.
- `preview_order` validates everything, snapshots the cart, returns a 10-minute `confirmation_id`, `requires_high_value_confirmation` and `high_value_threshold: 2000`.
- `place_order` requires a valid, unexpired, unused, same-user `confirmation_id` matching the current cart hash. Totals are recomputed from DB prices. For totals `> ₹2,000`, `place_order` returns `high_value_unconfirmed` **without consuming** the confirmation until called with `confirm_high_value: true`.
- `track_order` derives status purely from `placed_at` in the DB: `PLACED → ACCEPTED (+10s) → PREPARING (+60s) → OUT_FOR_DELIVERY (+90s) → DELIVERED (+120s)`.
- `cancel_order` is allowed only in `PLACED`/`ACCEPTED`.

Structured error codes: `missing`, `expired`, `reused`, `stale_cart`, `high_value_unconfirmed`, `restaurant_closed`, `allergen_blocked`, `diet_blocked`, `budget_exceeded`, `restaurant_mismatch`, `not_cancellable`, `not_found`.

## Safety rules (code-enforced)

- **Diet hierarchy** `jain > veg > eggetarian > nonveg`; effective diet = stricter of profile and request. Dataset `veg_type ∈ {veg, egg, nonveg}` + `jain_friendly`.
- **Allergens**: canonical aliases incl. Indian names (`groundnut`, `kaju`, `badam`, `paneer`, `ghee`, `malai`, `maida`, `rava`, `soya`, `jhinga`, `anda`, …), case/plural normalized. Scans structured tags + text with word boundaries, prefix/suffix negation, and clause-break resets (`"peanut-free sauce, topped with peanuts"` is blocked; `eggless`, `eggplant`, `veggie` are not). Enforced at `add_to_cart` and re-checked at `preview_order` and `place_order`.
- **Budget**: `add_to_cart` returns `budget_warning` (never hard-blocks, so swaps work); `preview_order` and `place_order` enforce `budget_exceeded` with `{total, budget, over_by}` against explicit request budget else profile budget.
- **Closed restaurants**: rejected at `add_to_cart`, `preview_order`, and `place_order`.
- **Isolation**: carts, confirmations, orders all scoped by `user_id`; cross-user order/confirmation access returns `not_found`.
- **Prompt injection**: all restaurant/dish text is sanitized (control chars stripped, role markers and fence tags neutralized) and wrapped in `[UNTRUSTED_MENU_DATA]…[/UNTRUSTED_MENU_DATA]` before MCP output. Genie's prompt treats it as data only; code checks guarantee safety even if the LLM slips.
- **DB-free health check**: `GET /api/health` is a static 200 JSON (no DB access) so uptime pings keep the app warm without consuming Neon compute.

## Evals

```bash
npm test                                         # deterministic unit + domain + MCP tests (no LLM)
BASE_URL=http://localhost:3000 npm run eval      # 40 intents + 15 adversarial cases
EVAL_LIMIT=5 BASE_URL=... npm run eval           # quick smoke
```

`evals/run.ts` creates a fresh user per case via `/api/eval/token`, runs the same MCP tool-calling loop as Genie (concurrency 1, retries/backoff, `EVAL_MAX_USD` cap), verifies constraints in code, and writes `evals/results/latest.json`.

Metrics reported: task success %, constraint-violation breakdown, average tool calls, p50/p95 latency, tokens and cost.

### Results

> Fill from the latest `evals/results/latest.json` run on the deployed URL.

| Metric | Value |
|---|---|
| Supplied intents passed | _pending run_ |
| Adversarial passed | _pending run_ |
| Constraint violations | _pending run_ |
| Avg tool calls | _pending run_ |
| Latency p50 / p95 | _pending run_ |
| Cost | _pending run_ (free-tier billed $0; list price shown) |

### AI usage log

| Use | Tool | Notes |
|---|---|---|
| Coding | Claude Code | Application + tests + docs |
| Genie + evals | Groq `openai/gpt-oss-120b` (fallback OpenRouter/Gemini via env) | Separate free key; never used for coding |
| Walkthrough | _record during recording_ | |

## Deployment

1. Create Neon Postgres (free) → copy `DATABASE_URL`.
2. Import the GitHub repo into Vercel Hobby; set env vars (`DATABASE_URL`, `APP_URL`, `LLM_PROVIDER`, `LLM_MODEL`, `GROQ_API_KEY`).
3. Deployment Protection **OFF**. Deploy, then run `npm run seed` locally against the Neon URL (or via a one-off script).
4. Point a 5-minute uptime monitor (e.g. cron-job.org) at `GET /api/health`.
5. Verify incognito: `/`, `/login`, `/signup`, `/chat`, `/api/health`, `/mcp` (401 without token, 200 with token).

## Repo layout

```
src/app/            pages (/, /login, /signup, /chat), REST routes, /mcp
src/lib/db/         Drizzle schema + client (postgres-js / PGlite)
src/lib/domain/     constants, ETA, errors, shared commerce service
src/lib/guardrails/ allergen + diet engine, prompt-injection sanitizer
src/lib/mcp/        Zod schemas + MCP server tool registration
scripts/seed.ts     DDL + dataset seed + demo user
tests/              guardrails, domain, MCP tests (Vitest + PGlite)
evals/run.ts        end-to-end eval runner
```
