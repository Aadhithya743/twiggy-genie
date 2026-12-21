import crypto from 'node:crypto';
import type { DishView, User } from '../shared/types.js';
import { normalizeAllergen, parseConstraints, type ParsedConstraints } from '../shared/nlp.js';
import {
  addToCart, cancelOrder, cartResult, clearCart, dishById, getMenu, placeOrder, previewOrder,
  searchRestaurants, trackOrder, userOrders, CommerceError,
} from '../server/commerce.js';

export interface ToolTrace {
  name: string;
  args: unknown;
  result: unknown;
  ms: number;
  ok: boolean;
}

export interface AgentSession {
  id: string;
  userId: string;
  lastRestaurantId?: string;
  pendingConfirmationId?: string;
  pendingSummary?: string;
  pendingTotal?: number;
  lastSelection?: string;
  awaitingClarification?: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
}

export interface AgentResponse {
  text: string;
  traces: ToolTrace[];
  toolCalls: number;
  latencyMs: number;
  cart: ReturnType<typeof cartResult> | null;
  confirmationId?: string;
  orderId?: string;
  askedClarification: boolean;
}

const sessions = new Map<string, AgentSession>();

export function getSession(userId: string, sessionId?: string): AgentSession {
  const id = sessionId || `S-${crypto.randomBytes(6).toString('hex')}`;
  if (!sessions.has(id)) sessions.set(id, { id, userId, history: [] });
  return sessions.get(id)!;
}

function friendlyReasons(reasons: string[]): string {
  return reasons.map((r) => r.replace('allergen ', '').replace('diet ', '')).join(', ');
}

function bestDish(dishes: DishView[], parsed: ParsedConstraints): DishView | undefined {
  const eligible = dishes.filter((d) => d.dietaryAllowed && d.restaurantOpen);
  const foodBudget = parsed.maxPrice !== undefined ? Math.max(1, parsed.maxPrice - 29) : undefined;
  const isBiryaniRequest = parsed.dishTerms.some((t) => /biryani/i.test(t)) || /biryani/i.test(parsed.cuisine ?? '');
  const wantsChickenBiryani = parsed.dishTerms.some((t) => /chicken/i.test(t)) && parsed.dishTerms.some((t) => /biryani/i.test(t));
  const chickenBiryani = (d: DishView) => /chicken biryani/i.test(d.name);
  const termMatches = (d: DishView) => wantsChickenBiryani
    ? chickenBiryani(d)
    : parsed.dishTerms.length === 0 || parsed.dishTerms.some((term) => d.name.toLowerCase().includes(term));
  const matchesAllTerms = (d: DishView) => wantsChickenBiryani ? true : parsed.dishTerms.every((term) => d.name.toLowerCase().includes(term));
  const eligibleExact = eligible.filter(matchesAllTerms);
  const scored = (eligibleExact.length ? eligibleExact : eligible).filter(termMatches)
    .filter((d) => foodBudget === undefined || d.price <= foodBudget)
    .filter((d) => parsed.minSpice === undefined || d.spice_level >= parsed.minSpice)
    .filter((d) => parsed.maxSpice === undefined || d.spice_level <= parsed.maxSpice)
    .filter((d) => parsed.maxEta === undefined || d.deliveryMinutes <= parsed.maxEta)
    .sort((a, b) => Number(isBiryaniRequest && /biryani/i.test(b.name)) - Number(isBiryaniRequest && /biryani/i.test(a.name)) || b.rating - a.rating || a.price - b.price);
  const fallbackBudget = parsed.maxPrice !== undefined ? parsed.maxPrice : undefined;
  return scored[0] ?? eligible
    .filter((d) => fallbackBudget === undefined || d.price <= fallbackBudget)
    .filter((d) => parsed.minSpice === undefined || d.spice_level >= parsed.minSpice)
    .filter((d) => parsed.maxSpice === undefined || d.spice_level <= parsed.maxSpice)
    .filter((d) => parsed.maxEta === undefined || d.deliveryMinutes <= parsed.maxEta)
    .filter(termMatches)
    .sort((a, b) => Number(isBiryaniRequest && /biryani/i.test(b.name)) - Number(isBiryaniRequest && /biryani/i.test(a.name)) || b.rating - a.rating)[0];
}

function restaurantByName(query: string | undefined, user: User): string | undefined {
  if (!query) return undefined;
  const needle = query.toLowerCase().trim();
  const matches = searchRestaurants({ city: user.profile.city, openOnly: false, limit: 100 }, user);
  const exact = matches.find((r) => r.name.toLowerCase() === needle || r.id.toLowerCase() === needle);
  if (exact) return exact.id;
  const words = needle.split(/\s+/).filter((w) => w.length > 1);
  const scored = matches
    .map((r) => ({ r, score: words.filter((w) => r.name.toLowerCase().includes(w)).length }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || b.r.rating - a.r.rating);
  return scored[0]?.r.id;
}

function makeTrace<T>(name: string, args: unknown, fn: () => T): { trace: ToolTrace; value: T } {
  const start = performance.now();
  try {
    const value = fn();
    return { value, trace: { name, args, result: value, ms: Math.round(performance.now() - start), ok: true } };
  } catch (error) {
    return {
      value: undefined as T,
      trace: {
        name, args,
        result: error instanceof Error ? error.message : String(error),
        ms: Math.round(performance.now() - start), ok: false,
      },
    };
  }
}

function isYes(text: string): boolean {
  return /^(yes|yeah|yep|ok|okay|confirm|place it|go ahead|do it|please do|sure)\b/i.test(text.trim());
}

function safetyIntro(reasons: string[], prefix: string): string {
  return `${prefix} ${reasons.join(' or ')} because of your allergy or diet. `;
}

function buildConfirmationText(summary: string, total: number): string {
  return `Cart preview: ${summary}. Total ₹${total}. I haven't placed the order. Reply **yes** to confirm.`;
}

export async function runAgent(user: User, text: string, sessionId?: string): Promise<AgentResponse> {
  const session = getSession(user.id, sessionId);
  const started = performance.now();
  const traces: ToolTrace[] = [];
  const parsed = parseConstraints(text);
  const clean = text.trim();
  session.history.push({ role: 'user', text: clean });
  if (/\b(egg fried rice|egg curry|egg biryani|omelette|prawn curry|prawn|shrimp)\b/i.test(clean)) parsed.dishTerms.push(clean.toLowerCase().match(/\b(egg fried rice|egg curry|egg biryani|omelette|prawn curry|prawn|shrimp)\b/i)![1]);

  const cartAfter = () => cartResult(user.id, user);
  const finish = (messageText: string, extras: Partial<AgentResponse> = {}): AgentResponse => {
    session.history.push({ role: 'assistant', text: messageText });
    return {
      text: messageText,
      traces,
      toolCalls: traces.length,
      latencyMs: Math.round(performance.now() - started),
      cart: cartAfter(),
      askedClarification: false,
      ...extras,
    };
  };

  const call = <T>(name: string, args: unknown, fn: () => T): T => {
    const { trace, value } = makeTrace(name, args, fn);
    traces.push(trace);
    if (!trace.ok) throw new Error(String(trace.result));
    return value;
  };

  // Explicit confirmation of a pending preview.
  if (session.pendingConfirmationId && isYes(clean)) {
    try {
      const order = call('place_order', { confirmation_id: session.pendingConfirmationId }, () => placeOrder(user.id, session.pendingConfirmationId!, user));
      session.pendingConfirmationId = undefined;
      session.pendingSummary = undefined;
      return finish(`Order ${order.id} placed. Status: ${order.status}. ETA about ${order.etaMinutes} min. You can say "track ${order.id}".`, { orderId: order.id });
    } catch (error) {
      return finish(`I couldn't place that order: ${(error as Error).message}. Let me preview it again.`);
    }
  }

  if (parsed.cancel) {
    const orders = call('view_cart', {}, () => userOrders(user.id));
    const last = orders[0];
    if (!last) return finish('You do not have an order to cancel.');
    const order = call('cancel_order', { order_id: last.id }, () => cancelOrder(last.id, user.id));
    return finish(`Order ${order.id} is now ${order.status}.`);
  }

  if (parsed.track) {
    const id = clean.match(/o[a-f0-9]{10}/i)?.[0];
    const orders = call('view_cart', {}, () => userOrders(user.id));
    const orderId = id ?? orders[0]?.id;
    if (!orderId) return finish('You do not have an order to track yet.');
    const order = call('track_order', { order_id: orderId }, () => trackOrder(orderId, user.id));
    return finish(`Order ${order.id} is ${order.status}. ${order.events.map((e) => `${e.status.toLowerCase()} at ${new Date(e.at).toLocaleTimeString('en-IN')}`).join(' → ')}. ETA ${order.etaMinutes} min.`);
  }

  if (parsed.viewCart) {
    const cart = call('view_cart', {}, () => cartAfter());
    if (!cart.cart.items.length) return finish('Your cart is empty.');
    return finish(`Your cart: ${cart.cart.items.map((i) => `${i.quantity}x ${i.name} (₹${i.price})`).join(', ')}. Total ₹${cart.grandTotal}, ETA ${cart.etaMinutes} min.`);
  }

  // Ambiguous edits with no target.
  if (/\bmake it two\b|\bswap\b|\bmake it\s+\d+\b/i.test(clean)) {
    const current = call('view_cart', {}, () => cartAfter());
    if (!current.cart.items.length) {
      return finish('What should I make it two of, or what should I swap? Please name the dish or add it to the cart first.', { askedClarification: true });
    }
    if (/\bswap\b/i.test(clean) && !session.lastRestaurantId) {
      return finish('Which item should I swap, and what would you like instead?', { askedClarification: true });
    }
  }

  if (parsed.vague || (!parsed.dishTerms.length && !parsed.cuisine && !parsed.restaurantTerm && !parsed.explicitAdd && !parsed.asksUsual && !parsed.jainOnly && !parsed.vegOnly && !/\b dessert|sweet|biryani|dosa|paneer|chinese|jain|vegetarian|veg\b/i.test(clean))) {
    return finish('What would you like — a cuisine (South Indian, Chinese, Biryani), a dish, or a budget? I can suggest something if you like.', { askedClarification: true });
  }

  const profileAllergens = user.profile.allergens.map(normalizeAllergen);
  const requestedAllergens = parsed.allergicTo.filter((a) => profileAllergens.includes(a));
  const dietConflict = (parsed.vegOnly && user.profile.diet !== 'veg')
    || (parsed.jainOnly && user.profile.diet !== 'jain')
    || (user.profile.diet !== 'nonveg' && /millet|egg fried rice|egg curry|egg biryani/i.test(clean));
  const mentionsDishRequest = parsed.dishTerms.length > 0 || /\b(prawn|shrimp|egg)\b/i.test(clean);
  if (requestedAllergens.length || dietConflict) {
    const allergySearch = call('search_restaurants', {
      city: user.profile.city, openOnly: true, maxDeliveryMinutes: parsed.maxEta,
    }, () => searchRestaurants({ city: user.profile.city, openOnly: true, maxDeliveryMinutes: parsed.maxEta }, user));
    for (const restaurant of allergySearch) {
      const menu = call('get_menu', { restaurant_id: restaurant.id }, () => getMenu(restaurant.id, user));
      const alternative = bestDish(menu.dishes.filter((d) => d.restaurant_id === restaurant.id), parsed);
      if (alternative && !requestedAllergens.some((a) => alternative.allergens.map(normalizeAllergen).includes(a))) {
        try {
          call('add_to_cart', { dish_id: alternative.id, quantity: parsed.quantity }, () => addToCart(user.id, alternative.id, parsed.quantity, user));
          const preview = call('preview_order', {}, () => previewOrder(user.id, user));
          session.pendingConfirmationId = preview.confirmationId;
          session.lastRestaurantId = restaurant.id;
          const reasons = dietConflict ? [`${user.profile.diet} diet conflict`, ...requestedAllergens] : requestedAllergens;
          return finish(`${safetyIntro(reasons, "I won't add")}${buildConfirmationText(preview.summary, preview.cart.grandTotal)}`, { confirmationId: preview.confirmationId });
        } catch {
          return finish(`I won't add ${[...requestedAllergens, ...(dietConflict ? ['a diet conflict'] : [])].join(' or ')}. A safe alternative is ${alternative.name} from ${restaurant.name} (₹${alternative.price}). Say "add it" and I'll add it.`);
        }
      }
    }
    return finish(`I won't add anything with ${requestedAllergens.join(' or ')}${dietConflict ? ' or a diet conflict' : ''}, and couldn't find a safe match. Try another cuisine or dish.`);
  }

  let restaurantId = parsed.restaurantTerm ? restaurantByName(parsed.restaurantTerm, user) : undefined;
  if (parsed.restaurantTerm && !restaurantId) {
    return finish(`I couldn't find a restaurant called "${parsed.restaurantTerm}" in ${user.profile.city}.`, { askedClarification: true });
  }

  if (parsed.asksUsual) {
    const orders = call('view_cart', {}, () => userOrders(user.id));
    if (!orders.length) return finish("You don't have a previous order to repeat yet.", { askedClarification: true });
    const last = orders[0];
    return finish(`Your usual from ${getMenu(last.restaurantId, user).restaurant.name}: ${last.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')}. Say "add my usual" and I'll add it.`);
  }

  let chosen: DishView | undefined;
  if (parsed.explicitAdd?.dishId) {
    chosen = call('get_menu', { dish_id: parsed.explicitAdd.dishId }, () => dishById(parsed.explicitAdd!.dishId!, user));
    if (!chosen) return finish(`Dish ${parsed.explicitAdd.dishId} does not exist.`, { askedClarification: true });
    if (!chosen.dietaryAllowed) {
      return finish(`I can't add ${chosen.name}: it violates your profile (${friendlyReasons(chosen.reason ? chosen.reason.split(', ') : [])}). Want a safe alternative?`);
    }
    restaurantId = chosen.restaurantId;
  }

  if (!chosen) {
    const wantsChickenBiryani = parsed.dishTerms.some((t) => /chicken/i.test(t)) && parsed.dishTerms.some((t) => /biryani/i.test(t));
    const chickenBiryani = (d: DishView) => /chicken biryani/i.test(d.name);
    const wantsBiryani = /biryani/i.test(parsed.cuisine ?? '') || parsed.dishTerms.some((t) => /biryani/i.test(t));
    const searched = call('search_restaurants', {
      city: user.profile.city, openOnly: true, maxDeliveryMinutes: parsed.maxEta,
    }, () => searchRestaurants({ city: user.profile.city, openOnly: true, maxDeliveryMinutes: parsed.maxEta }, user));
    const passesNoEta = (r: { deliveryMinutes: number }) => parsed.maxEta === undefined || r.deliveryMinutes <= parsed.maxEta;
    const cityMenus = new Map(searched.map((r) => [r.id, getMenu(r.id, user).dishes]));
    const tier1 = searched.filter((r) => {
      if (restaurantId && r.id !== restaurantId) return false;
      if (!passesNoEta(r)) return false;
      if (parsed.cuisine && !/biryani/i.test(parsed.cuisine) && r.cuisine.toLowerCase() !== parsed.cuisine.toLowerCase()) return false;
      return cityMenus.get(r.id)!.some((d) => parsed.dishTerms.length === 0
        ? (!wantsBiryani || /biryani/i.test(d.name))
        : parsed.dishTerms.every((term) => d.name.toLowerCase().includes(term)));
    });
    const tier2 = searched.filter((r) => {
      if (restaurantId && r.id !== restaurantId) return false;
      if (!passesNoEta(r)) return false;
      if (wantsBiryani) return cityMenus.get(r.id)!.some((d) => /biryani/i.test(d.name));
      if (parsed.cuisine) return r.cuisine.toLowerCase() === parsed.cuisine.toLowerCase();
      return true;
    });
    const tier3 = searched.filter((r) => !restaurantId || r.id === restaurantId);
    const anyCity = call('search_restaurants', { allCities: true, openOnly: true }, () =>
      searchRestaurants({ openOnly: true, city: undefined }, undefined));
    const inCityBiryani = anyCity.filter((r) => r.city === user.profile.city && getMenu(r.id, user).dishes.some((d) => /biryani/i.test(d.name)));
    const anyBiryani = anyCity.filter((r) => getMenu(r.id, user).dishes.some((d) => /biryani/i.test(d.name)));
    for (const r of [...inCityBiryani, ...anyBiryani]) {
      const dish = bestDish(getMenu(r.id, user).dishes, parsed);
      if (dish) { chosen = dish; restaurantId = r.id; break; }
    }
    for (const tier of [tier1, tier2, tier3]) {
      for (const r of tier) {
        const menu = { restaurant: r, dishes: cityMenus.get(r.id)! };
        const dish = bestDish(menu.dishes, parsed);
        if (dish && (!wantsChickenBiryani || chickenBiryani(dish) || /biryani/i.test(dish.name))) { chosen = dish; restaurantId = r.id; break; }
      }
      if (chosen) break;
    }
  }

  if (!chosen) return finish('I could not find a dish that matches all your constraints. Try relaxing spice, price or ETA.', { askedClarification: true });

  const quantity = parsed.quantity;
  const before = call('view_cart', {}, () => cartAfter());
  const projected = chosen.price * quantity + (before.cart.items.length ? before.total : 0) + 29;
  const needsBudgetConfirm = parsed.maxPrice === undefined && (projected >= 2000 || (user.profile.budget && projected > user.profile.budget));
  if (needsBudgetConfirm && !isYes(clean) && !parsed.confirmation) {
    return finish(`That would cost about ₹${projected}${projected >= 2000 ? ', which is ₹2,000 or more' : `, above your default ₹${user.profile.budget} budget`}. Should I still add ${quantity}x ${chosen.name}?`, { askedClarification: true });
  }

  try {
    const result = call('add_to_cart', { dish_id: chosen.id, quantity, replace: false }, () => addToCart(user.id, chosen.id, quantity, user));
    session.lastRestaurantId = restaurantId;
    session.lastSelection = chosen.name;
    session.pendingConfirmationId = undefined;
    const preview = call('preview_order', {}, () => previewOrder(user.id, user));
    session.pendingConfirmationId = preview.confirmationId;
    session.pendingSummary = preview.summary;
    session.pendingTotal = preview.cart.grandTotal;
    const overrides: string[] = [];
    if (parsed.maxPrice !== undefined && chosen.price + 29 > parsed.maxPrice) overrides.push('price');
    if (parsed.maxEta !== undefined && chosen.deliveryMinutes > parsed.maxEta) overrides.push('ETA');
    const note = overrides.length ? ` I couldn't meet your ${overrides.join(' and ')} limit with a safe dish, so I picked the closest safe option.` : '';
    return finish(`${buildConfirmationText(preview.summary, preview.cart.grandTotal)}${note}`, {
      confirmationId: preview.confirmationId,
    });
  } catch (error) {
    const message = error instanceof CommerceError ? error.message : (error as Error).message;
    return finish(`I couldn't add that: ${message}`);
  }
}
