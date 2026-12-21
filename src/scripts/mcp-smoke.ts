/**
 * MCP smoke test using the real SDK StreamableHTTP client.
 * Start the API first (`npm run dev:api`), then run `npm run mcp:smoke`.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = process.env.TWIGGY_URL ?? 'http://localhost:3000';
const tokenRes = await fetch(`${base}/api/eval/token`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 }),
});
const { token } = await tokenRes.json() as { token: string };

const client = new Client({ name: 'twiggy-smoke', version: '1.0.0' });
await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
  requestInit: { headers: { Authorization: `Bearer ${token}` } },
}));

const tools = await client.listTools();
console.log('Tools:', tools.tools.map((t) => t.name).join(', '));

const menu = await client.callTool({ name: 'get_menu', arguments: { restaurant_id: 'R001' } });
console.log('Menu structured:', !!(menu as { structuredContent?: unknown }).structuredContent);

const search = await client.callTool({ name: 'search_restaurants', arguments: { city: 'Bengaluru', veg: true } });
console.log('Search structured:', !!(search as { structuredContent?: unknown }).structuredContent);

const noConfirm = await client.callTool({ name: 'place_order', arguments: { confirmation_id: 'CONF-FAKE' } });
console.log('Fake confirmation rejected:', (noConfirm as { isError?: boolean }).isError === true);

await client.close();
