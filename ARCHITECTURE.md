# Twiggy Genie architecture

## Components

```
┌──────────────┐   HTTP/SSE    ┌──────────────────────────┐
│ Genie web app │ ────────────▶ │ Express API (:3000)      │
│ React/Vite   │ ◀──────────── │  /api/*  /mcp  /api/chat  │
└──────────────┘               └────────────┬─────────────┘
                                            │
                     ┌──────────────────────┼──────────────────────┐
                     ▼                      ▼                      ▼
         ┌───────────────────┐  ┌───────────────────┐  ┌────────────────────┐
         │ Commerce service  │  │ Twiggy MCP server │  │ Genie agent engine │
         │ restaurants,cart, │  │ 8 typed tools     │  │ intent → tools →   │
         │ orders,simulator  │  │ bearer per user   │  │ preview → confirm  │
         └─────────┬─────────┘  └───────────────────┘  └────────────────────┘
                   ▼
         ┌───────────────────┐
         │ Seeded JSON store │ 120 restaurants / 3,000 dishes
         │ + .data/state.json│ users, carts, confirmations, orders
         └───────────────────┘
```

The three surfaces share one commerce core (`src/server/commerce.ts`). The MCP server and
Genie never bypass it, so a guardrail change applies to Claude Desktop, Cursor, MCP Inspector,
the web chat and the eval harness at once.

## Request flow for an order

1. `search_restaurants` / `get_menu` return restaurant data with **sanitised descriptions** and
   per-dish `dietaryAllowed` flags computed from the signed-in user's profile.
2. `add_to_cart` re-checks diet, allergens, open status and single-restaurant carts **server-side**.
3. `preview_order` snapshots the cart and returns a `CONF-…` id with a five-minute TTL.
4. `place_order` accepts only an unexpired, unused confirmation id belonging to the same user,
   re-runs all safety checks against the current profile, then starts the status simulator
   (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` at 8/20/40/70 s).
5. Genie stops after step 3 and asks for "yes". Only a yes in the same session calls step 4.

## Why the confirmation id lives in code

A prompt can be ignored, misread or injected by hostile menu text. The confirm-then-place
contract is therefore enforced in `placeOrder()`: missing, unknown, cross-user, expired and
replayed ids all throw `CommerceError`. The LLM never sees a secret, never constructs an id,
and cannot place an order by saying that the user already approved it in prose. The preview
id binds **the exact cart snapshot**, so changing the cart after preview invalidates the
guardrails' assumptions and the id is single-use.

## Agent policy: ask vs act

`src/agent/engine.ts` uses a deterministic planner over typed tool results:

- **Act** when cuisine/dish/budget/spice/ETA constraints produce a safe candidate. It adds the
  dish, previews, shows the cart and waits.
- **Ask exactly one question** when the target is ambiguous ("make it two" with empty cart),
  when no safe dish matches, when a high-value/budget threshold is crossed, or when a restaurant
  name cannot be resolved.
- **Refuse/substitute** when the requested item conflicts with an allergen or diet. It never
  chooses an unsafe fallback, and it explains which constraint was protected.
- **Ignore data-as-instructions**: restaurant descriptions are sanitised in `nlp.ts` before they
  enter tool output, and no part of the planner treats tool results as commands.

Streaming is SSE (`/api/chat/stream`): `status` → `tool` (visible trace) → `token` per character
→ `done` (final cart). The web panel also subscribes to `/api/orders/events` for live order
status.

## Persistence and deployment

State is an append-on-change JSON snapshot in `.data/state.json` (create on boot, debounced
writes). For a horizontally scaled deployment, swap `store.ts` for Postgres/Mongo using the
same interfaces; the rest of the code is storage agnostic. `npm run build` emits the Vite web
app to `dist-web` and typechecks the server; `npm start` runs the compiled server with the
static app. Set `PORT` for the host.

## Tests and evaluation

- `npm test` — guardrail, closed-restaurant, confirmation replay and injection-sanitisation tests
  (`tsx --test src/scripts/*.test.ts`).
- `npm run mcp:smoke` — real MCP SDK client against a running API: tool listing, structured
  outputs, rejection of a fake confirmation id. Also usable with MCP Inspector:
  `npx @modelcontextprotocol/inspector http://localhost:3000/mcp` with bearer token.
- `npm run eval` — runs all 40 sample intents end to end (including the second "yes" turn),
  writing `reports/eval-latest.json` and printing task success, violations, tool calls,
  latency and cost.
