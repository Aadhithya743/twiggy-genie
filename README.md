# Twiggy Genie

AI-assisted food ordering for Twiggy: a commerce API, a remote authenticated MCP server, and
Genie — Twiggy's own streaming web agent. All three use the same commerce core and the same
guardrails.

## Quick start

```bash
npm install
npm run dev              # API on :3000, Genie web app on :5173
# or, for a production-style run:
npm run build && npm start
```

Open `http://127.0.0.1:5173/` (or `http://localhost:5173/` if your browser resolves localhost to IPv4). Genie signs
you in as a demo veg user with a peanut allergy; use the chat to order, edit and confirm.

## Test token for automated tests

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H 'Content-Type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
# {"token":"twg_...","userId":"U..."}
```

The token is a bearer credential for **one fresh user** with that profile. Use it as:

```
Authorization: Bearer twg_...
```

on every `/api/*` and `/mcp` request. `diet` accepts `veg`, `jain`, `eggetarian`, `nonveg`;
allergens use IDs such as `peanut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`, `tree_nut`;
`city` is one of Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune.

## MCP server

Endpoint: **`/mcp`** (Streamable HTTP, stateless, bearer auth per user).

Tools (all with typed input and output schemas):

| Tool | Purpose |
|---|---|
| `search_restaurants` | filters: cuisine, query, veg, jain, rating, delivery ETA, open, price |
| `get_menu` | dish ids, diet tags, allergens, spice, price, prep time, safety flags |
| `add_to_cart` | adds a dish; rejects allergens, diet violations and closed restaurants |
| `view_cart` | cart, totals, ETA and violations |
| `preview_order` | returns a `CONF-…` id valid for 5 minutes |
| `place_order` | requires a valid preview id from the same user |
| `track_order` | current status and event history |
| `cancel_order` | cancels a live order |

Connect MCP Inspector:

```bash
npm run dev:api
npx @modelcontextprotocol/inspector http://localhost:3000/mcp
# choose Streamable HTTP, header Authorization: Bearer twg_... from /api/eval/token
```

Claude Desktop / Cursor use the same URL with the bearer header. A real SDK client smoke test:

```bash
npm run mcp:smoke
```

### Confirmation flow

`place_order` **never** succeeds without an unexpired, unused confirmation id returned by
`preview_order`. It also checks that the id belongs to the calling user and revalidates the
whole cart against that user's current profile. This is enforced in code, not by prompting;
see `ARCHITECTURE.md` for the reasoning.

## Commerce API

| Method | Path | Auth | Description |
|---|---|---|---|
| POST | `/api/eval/token` | no | fresh eval user, returns `{token}` |
| POST | `/api/auth/signup` | no | `{name,email,password,profile}` |
| POST | `/api/auth/login` | no | `{email,password}` |
| GET/PATCH | `/api/me` | yes | profile incl. address, diet, allergens, budget |
| GET | `/api/restaurants` | yes | filters: `city,cuisine,query,veg,jain,minRating,maxDeliveryMinutes,openOnly,maxPrice,limit` |
| GET | `/api/restaurants/:id/menu` | yes | menu with safety flags |
| GET | `/api/cart` | yes | current cart |
| POST | `/api/cart/items` | yes | `{dish_id,quantity}` |
| DELETE | `/api/cart` | yes | clear cart |
| POST | `/api/orders/preview` | yes | preview + confirmation id |
| POST | `/api/orders` | yes | `{confirmation_id}` |
| GET | `/api/orders` / `/api/orders/:id` | yes | orders / one order |
| POST | `/api/orders/:id/cancel` | yes | cancel |
| GET | `/api/orders/events` | yes | SSE live status |
| POST | `/api/chat` / `/api/chat/stream` | yes | Genie JSON / SSE streaming |

Delivery ETA = `prep_minutes` + distance-based travel from restaurant coordinates to the user's
city centre/address. Closed restaurants are excluded from ordering and from `search_restaurants`
by default.

## Guardrails

- Diet (`veg`, `jain`, `eggetarian`, `nonveg`) and allergen checks run in `dishViolations()` and
  again in `addToCart()` and `placeOrder()`; the agent cannot override them.
- ₹2,000+ total (or a total above the profile's default budget) asks the user again before
  adding; no order is placed without explicit "yes" after a cart preview.
- Restaurant descriptions are treated as untrusted data. Prompt-injection text found in the
  dataset is stripped from tool output and never followed.
- Per-user carts/orders and per-user confirmation ids prevent cross-user access.

## Evals

```bash
npm run eval
```

Runs all 40 sample intents end to end (two turns when confirmation is required) and prints task
success, constraint violations, average tool calls, average latency and estimated cost. Raw
numbers are written to `reports/eval-latest.json`.

Last run (deterministic local planner, no LLM API key required):

| Metric | Result |
|---|---|
| Intents | 40 |
| Task success | 40/40 (100%) |
| Constraint violations | 0 |
| Average tool calls / intent | 5.42 |
| Average latency / intent | ~10-16 ms |
| Estimated cost | $0.0160 total (reporting convention: $0.0004 per turn) |

The planner is intentionally deterministic so evaluation is reproducible and offline; tool
traces, safety checks and the confirmation contract are identical to an LLM-driven client.
Set up an LLM gateway is optional — the MCP tools are model-agnostic.

## Project layout

```
data/                 seeded restaurants, dishes, intents (from the brief)
src/shared/           types, NLP constraints, sanitisation
src/server/           Express API, seeded store, commerce core
src/mcp/              MCP tools with typed I/O
src/agent/            Genie planner and streaming integration
src/web/              React chat UI
src/scripts/          eval, MCP smoke test, unit tests
ARCHITECTURE.md       design and walkthrough notes
```

## Deployment

`npm run build` produces `dist-web` and typechecks the server; `npm start` serves everything on
`PORT` (default 3000). Point your reverse proxy at that port and forward `Authorization`
headers to `/mcp`. State lives in `.data/state.json`; mount a persistent volume or replace
`src/server/store.ts` with a managed database for multi-instance deployments.
