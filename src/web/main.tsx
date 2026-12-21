import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';

type CartItem = {
  id: string;
  name: string;
  price: number;
  quantity: number;
  allergens: string[];
  veg_type: string;
};
type Cart = {
  items: CartItem[];
  restaurantId: string | null;
  grandTotal: number;
  etaMinutes: number;
};
type Trace = { name: string; args: unknown; result: unknown; ok: boolean; ms: number };
type Message = { role: 'user' | 'assistant'; text: string; traces?: Trace[] };
type Order = { id: string; status: string; etaMinutes: number; items: CartItem[] };

const PROFILE = {
  name: 'Maya',
  email: `maya-${Math.random().toString(36).slice(2, 8)}@twiggy.test`,
  password: 'demo1234',
  address: 'MG Road',
  city: 'Bengaluru',
  diet: 'veg',
  allergens: ['peanut'],
  budget: 500,
};

async function api(path: string, options: RequestInit = {}, token?: string) {
  const res = await fetch(path, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? `HTTP ${res.status}`);
  return res.json();
}

function App() {
  const [token, setToken] = useState<string>(() => localStorage.getItem('twiggy_token') ?? '');
  const [messages, setMessages] = useState<Message[]>([
    { role: 'assistant', text: "Hi! I'm Genie. Tell me what you're craving — I'll check the menu, respect your diet and allergens, and show you a preview before ordering." },
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [cart, setCart] = useState<Cart>({ items: [], restaurantId: null, grandTotal: 0, etaMinutes: 0 });
  const [orders, setOrders] = useState<Order[]>([]);
  const [sessionId] = useState(() => `web-${Math.random().toString(36).slice(2)}`);
  const [traces, setTraces] = useState<Trace[]>([]);
  const [error, setError] = useState('');
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => { localStorage.setItem('twiggy_token', token); }, [token]);

  useEffect(() => {
    if (!token) return;
    api('/api/cart', {}, token).then((c) => setCart(c.cart ?? c)).catch(() => undefined);
    api('/api/orders', {}, token).then((o) => setOrders(o.orders)).catch(() => undefined);
    const source = new EventSource(`/api/orders/events?token=${encodeURIComponent(token)}`);
    source.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.orders) setOrders(data.orders);
      } catch { /* ignore */ }
    };
    return () => source.close();
  }, [token]);

  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [messages, traces]);

  async function login() {
    try {
      const result = await api('/api/auth/signup', { method: 'POST', body: JSON.stringify(PROFILE) });
      setToken(result.token);
      setError('');
    } catch (e) {
      try {
        const result = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ email: PROFILE.email, password: PROFILE.password }),
        });
        setToken(result.token);
        setError('');
      } catch (e2) { setError((e2 as Error).message); }
    }
  }

  async function send() {
    const text = input.trim();
    if (!text || busy || !token) return;
    setInput('');
    setBusy(true);
    setError('');
    setMessages((m) => [...m, { role: 'user', text }]);
    setTraces([]);
    let assistantText = '';
    const responseTraces: Trace[] = [];
    setMessages((m) => [...m, { role: 'assistant', text: '' }]);
    const updateLast = (value: string, traceList: Trace[] = []) => {
      assistantText = value;
      setMessages((m) => {
        const next = [...m];
        next[next.length - 1] = { role: 'assistant', text: value, traces: traceList };
        return next;
      });
    };
    try {
      const res = await fetch('/api/chat/stream', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ text, sessionId }),
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const chunks = buffer.split('\n\n');
        buffer = chunks.pop() ?? '';
        for (const chunk of chunks) {
          const event = /^event: (.+)$/m.exec(chunk)?.[1];
          const dataLine = /^data: (.+)$/m.exec(chunk)?.[1];
          if (!event || !dataLine) continue;
          const data = JSON.parse(dataLine);
          if (event === 'tool') {
            responseTraces.push(data);
            setTraces([...responseTraces]);
            updateLast(assistantText, [...responseTraces]);
          } else if (event === 'token') {
            updateLast(assistantText + data.text, [...responseTraces]);
          } else if (event === 'done') {
            updateLast(data.text, responseTraces);
            setCart(data.cart?.cart ?? data.cart ?? cart);
            api('/api/orders', {}, token).then((o) => setOrders(o.orders)).catch(() => undefined);
          } else if (event === 'error') {
            setError(data.message);
          }
        }
      }
    } catch (e) { setError((e as Error).message); }
    setBusy(false);
  }

  return (
    <div className="app">
      <header>
        <div className="brand"><span className="spark">✦</span> Genie <small>by Twiggy</small></div>
        <div className="profile-pill">
          {token ? `${PROFILE.city} · ${PROFILE.diet.toUpperCase()} · no ${PROFILE.allergens.join(', ')}` : 'Not signed in'}
          {!token && <button onClick={login}>Sign in</button>}
        </div>
      </header>
      <main>
        <section className="chat">
          <div className="messages" ref={scrollRef}>
            {messages.map((m, i) => (
              <div key={i} className={`message ${m.role}`}>
                <div className="bubble">{m.text || (busy ? <span className="typing">…</span> : '')}</div>
                {m.traces && m.traces.length > 0 && (
                  <div className="trace">
                    {m.traces.map((t, j) => (
                      <div key={j} className={`trace-row ${t.ok ? '' : 'failed'}`}>
                        <span className="trace-name">{t.name}</span>
                        <span className="trace-args">{JSON.stringify(t.args)}</span>
                        <span className="trace-ms">{t.ms}ms</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
          {error && <div className="error">{error}</div>}
          <form className="composer" onSubmit={(e) => { e.preventDefault(); void send(); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} placeholder={token ? 'Ask for food, edits, or “yes” to confirm…' : 'Sign in to order…'} disabled={!token || busy} />
            <button type="submit" disabled={!token || busy || !input.trim()}>Send</button>
          </form>
          <div className="suggestions">
            {['Something spicy under ₹300 in 30 min', 'Make it two', 'View cart'].map((s) => (
              <button key={s} onClick={() => setInput(s)} disabled={!token}>{s}</button>
            ))}
          </div>
        </section>
        <aside className="panel">
          <h2>Live cart</h2>
          {cart.items.length === 0 ? <p className="empty">Your cart is empty.</p> : (
            <>
              <p className="restaurant">{cart.restaurantId}</p>
              <ul>
                {cart.items.map((i) => (
                  <li key={i.id}>
                    <span>{i.quantity}× {i.name}</span>
                    <span>₹{i.price * i.quantity}</span>
                    {i.allergens.length > 0 && <small>{i.allergens.join(', ')}</small>}
                  </li>
                ))}
              </ul>
              <div className="totals">
                <div><span>ETA</span><strong>{cart.etaMinutes} min</strong></div>
                <div><span>Total</span><strong>₹{cart.grandTotal}</strong></div>
              </div>
            </>
          )}
          <h2>Orders</h2>
          {orders.length === 0 ? <p className="empty">No orders yet.</p> : (
            <ul className="orders">
              {orders.map((o) => (
                <li key={o.id}><strong>{o.id}</strong><span className={`status ${o.status.toLowerCase()}`}>{o.status}</span><small>{o.etaMinutes} min · {o.items.length} items</small></li>
              ))}
            </ul>
          )}
        </aside>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
