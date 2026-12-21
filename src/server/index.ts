import express, { type Request, type Response } from 'express';
import cors from 'cors';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createTwiggyMcpServer } from '../mcp/tools.js';
import { runAgent } from '../agent/engine.js';
import { normalizeAllergen, normalizeDiet } from '../shared/nlp.js';
import {
  CITY_CENTERS, createToken, createUser, db, userFromToken, userFromId, allRestaurants,
} from './store.js';
import {
  CommerceError, addToCart, cancelOrder, cartResult, clearCart, getMenu, placeOrder, previewOrder,
  searchRestaurants, trackOrder, userOrders,
} from './commerce.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
app.use(cors({ exposedHeaders: ['Mcp-Session-Id'] }));
app.use(express.json({ limit: '2mb' }));

function bearer(req: Request): string | undefined {
  const header = req.header('authorization') ?? '';
  return header.match(/^Bearer\s+(.+)$/i)?.[1] ?? (typeof req.query.token === 'string' ? req.query.token : undefined);
}

function requireUser(req: Request, res: Response) {
  const user = userFromToken(bearer(req));
  if (!user) {
    res.status(401).json({ error: 'UNAUTHORIZED', message: 'Missing or invalid bearer token' });
    return null;
  }
  return user;
}

function commerceError(res: Response, error: unknown) {
  if (error instanceof CommerceError) {
    res.status(error.code === 'NOT_FOUND' ? 404 : error.code === 'FORBIDDEN' ? 403 : 400).json({
      error: error.code, message: error.message, details: error.details,
    });
    return;
  }
  console.error(error);
  res.status(500).json({ error: 'INTERNAL', message: (error as Error).message });
}

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'twiggy-genie', time: new Date().toISOString() }));

app.post('/api/eval/token', (req, res) => {
  const profile = req.body?.profile ?? req.body ?? {};
  const city = String(profile.city ?? 'Bengaluru');
  const user = createUser({
    name: profile.name ?? 'Eval User',
    email: profile.email ?? `eval-${crypto.randomBytes(4).toString('hex')}@twiggy.test`,
    address: profile.address ?? `${city} city centre`,
    city,
    diet: normalizeDiet(String(profile.diet ?? 'nonveg')),
    allergens: Array.isArray(profile.allergens) ? profile.allergens.map((a: string) => normalizeAllergen(a)) : [],
    budget: Number(profile.budget ?? 500),
    default_budget: Number(profile.budget ?? 500),
    lat: CITY_CENTERS[city]?.lat,
    lng: CITY_CENTERS[city]?.lng,
  });
  res.status(201).json({ token: user.token, userId: user.id });
});

app.post('/api/auth/signup', (req, res) => {
  const { name, email, password, profile = {} } = req.body ?? {};
  if (!email || !password) return res.status(400).json({ error: 'INVALID', message: 'email and password required' });
  if (Object.values(db.users).some((u) => u.profile.email === email)) {
    return res.status(409).json({ error: 'CONFLICT', message: 'email already registered' });
  }
  const city = String(profile.city ?? 'Bengaluru');
  const user = createUser({
    name: name ?? email.split('@')[0],
    email,
    address: profile.address ?? `${city} city centre`,
    city,
    diet: normalizeDiet(String(profile.diet ?? 'nonveg')),
    allergens: Array.isArray(profile.allergens) ? profile.allergens.map((a: string) => normalizeAllergen(a)) : [],
    budget: Number(profile.budget ?? 500),
    default_budget: Number(profile.budget ?? 500),
    lat: CITY_CENTERS[city]?.lat,
    lng: CITY_CENTERS[city]?.lng,
  }, password);
  res.status(201).json({ token: user.token, userId: user.id, profile: user.profile });
});

app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body ?? {};
  const user = Object.values(db.users).find((u) => u.profile.email === email && u.passwordHash === crypto.scryptSync(String(password ?? ''), 'twiggy-genie-salt', 32).toString('hex'));
  if (!user) return res.status(401).json({ error: 'UNAUTHORIZED', message: 'invalid credentials' });
  res.json({ token: user.token, userId: user.id, profile: user.profile });
});

app.get('/api/me', (req, res) => {
  const user = requireUser(req, res);
  if (user) res.json({ userId: user.id, profile: user.profile });
});

app.patch('/api/me', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  const patch = req.body ?? {};
  const city = patch.city ?? user.profile.city;
  user.profile = {
    ...user.profile,
    ...patch,
    city,
    diet: patch.diet ? normalizeDiet(String(patch.diet)) : user.profile.diet,
    allergens: patch.allergens ? patch.allergens.map((a: string) => normalizeAllergen(a)) : user.profile.allergens,
    budget: patch.budget ?? patch.default_budget ?? user.profile.budget,
    lat: CITY_CENTERS[city]?.lat ?? user.profile.lat,
    lng: CITY_CENTERS[city]?.lng ?? user.profile.lng,
  };
  db.users[user.id] = user;
  res.json({ profile: user.profile });
});

app.get('/api/restaurants', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json({ restaurants: searchRestaurants({
      query: req.query.query as string,
      city: req.query.city as string,
      cuisine: req.query.cuisine as string,
      veg: req.query.veg === 'true',
      jain: req.query.jain === 'true',
      minRating: req.query.minRating ? Number(req.query.minRating) : undefined,
      maxDeliveryMinutes: req.query.maxDeliveryMinutes ? Number(req.query.maxDeliveryMinutes) : undefined,
      openOnly: req.query.openOnly !== 'false',
      maxPrice: req.query.maxPrice ? Number(req.query.maxPrice) : undefined,
      limit: req.query.limit ? Number(req.query.limit) : undefined,
    }, user) });
  } catch (error) { commerceError(res, error); }
});

app.get('/api/restaurants/:id/menu', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.json(getMenu(req.params.id, user)); }
  catch (error) { commerceError(res, error); }
});

app.get('/api/cart', (req, res) => {
  const user = requireUser(req, res);
  if (user) res.json(cartResult(user.id, user));
});

app.post('/api/cart/items', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.json(addToCart(user.id, String(req.body.dish_id), Number(req.body.quantity ?? 1), user)); }
  catch (error) { commerceError(res, error); }
});

app.delete('/api/cart', (req, res) => {
  const user = requireUser(req, res);
  if (user) res.json(clearCart(user.id));
});

app.post('/api/orders/preview', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.json(previewOrder(user.id, user)); }
  catch (error) { commerceError(res, error); }
});

app.post('/api/orders', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.status(201).json({ order: placeOrder(user.id, String(req.body.confirmation_id ?? ''), user) }); }
  catch (error) { commerceError(res, error); }
});

app.get('/api/orders', (req, res) => {
  const user = requireUser(req, res);
  if (user) res.json({ orders: userOrders(user.id) });
});

app.get('/api/orders/events', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const send = () => {
    const orders = userOrders(user.id);
    res.write(`data: ${JSON.stringify({ orders })}\n\n`);
  };
  send();
  const interval = setInterval(send, 3000);
  req.on('close', () => clearInterval(interval));
});

app.get('/api/orders/:id', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.json({ order: trackOrder(req.params.id, user.id) }); }
  catch (error) { commerceError(res, error); }
});

app.post('/api/orders/:id/cancel', (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try { res.json({ order: cancelOrder(req.params.id, user.id) }); }
  catch (error) { commerceError(res, error); }
});

app.post('/api/chat', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  try {
    res.json(await runAgent(user, String(req.body.text ?? ''), req.body.sessionId ? String(req.body.sessionId) : undefined));
  } catch (error) { commerceError(res, error); }
});

app.post('/api/chat/stream', async (req, res) => {
  const user = requireUser(req, res);
  if (!user) return;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  const send = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  try {
    send('status', { text: 'Thinking…' });
    const response = await runAgent(user, String(req.body.text ?? ''), req.body.sessionId ? String(req.body.sessionId) : undefined);
    for (const trace of response.traces) send('tool', trace);
    for (const char of Array.from(response.text)) send('token', { text: char });
    send('done', response);
  } catch (error) {
    send('error', { message: (error as Error).message });
  }
  res.end();
});

app.get('/api/dataset/restaurants', (_req, res) => res.json({ restaurants: allRestaurants() }));

// MCP: stateless Streamable HTTP, authenticated per user by bearer token.
app.all('/mcp', async (req, res) => {
  const user = userFromToken(bearer(req));
  if (!user) return res.status(401).json({
    jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: supply a Twiggy bearer token' }, id: null,
  });
  try {
    const server = createTwiggyMcpServer(user);
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
    res.on('close', () => { void transport.close(); void server.close(); });
  } catch (error) {
    console.error('MCP error', error);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal server error' }, id: null });
  }
});

const webDir = path.resolve(__dirname, '../../dist-web');
if (fs.existsSync(webDir)) {
  app.use(express.static(webDir));
  app.get(/^(?!\/api|\/mcp).*/, (_req, res) => res.sendFile(path.join(webDir, 'index.html')));
}

const PORT = Number(process.env.PORT ?? 3000);
app.listen(PORT, () => console.log(`Twiggy Genie listening on http://localhost:${PORT}`));

export { app };
