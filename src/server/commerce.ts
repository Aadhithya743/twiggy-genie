import crypto from 'node:crypto';
import type {
  Cart, CartItem, Confirmation, Dish, DishView, Order, OrderStatus, Restaurant, RestaurantView, User,
} from '../shared/types.js';
import { dishViolations, sanitizeRestaurantDescription } from '../shared/nlp.js';
import {
  allDishes, allRestaurants, CITY_CENTERS, cartFor, getConfirmation, getDish, getOrder, getRestaurant,
  newConfirmation, newOrder, ordersFor, persist, travelMinutes, userFromId,
} from './store.js';

export const DELIVERY_FEE = 29;
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
export const HIGH_VALUE_THRESHOLD = 2000;

export class CommerceError extends Error {
  constructor(public code: string, message: string, public details: unknown = null) {
    super(message);
  }
}

export interface SearchOptions {
  city?: string;
  cuisine?: string;
  query?: string;
  veg?: boolean;
  jain?: boolean;
  minRating?: number;
  maxDeliveryMinutes?: number;
  openOnly?: boolean;
  maxPrice?: number;
  limit?: number;
  userId?: string;
}

export function searchRestaurants(options: SearchOptions, user?: User): RestaurantView[] {
  const city = options.city ?? user?.profile.city;
  const center = user ? user.profile : CITY_CENTERS[city ?? 'Bengaluru'];
  const query = options.query?.toLowerCase().trim();
  const menuCache = new Map<string, MenuResult>();
  const menuFor = (id: string): MenuResult => {
    if (!menuCache.has(id)) menuCache.set(id, getMenu(id, user));
    return menuCache.get(id)!;
  };
  const matches = allRestaurants().filter((restaurant) => {
    if (city && restaurant.city.toLowerCase() !== city.toLowerCase()) return false;
    if (options.openOnly && !restaurant.is_open) return false;
    if (options.cuisine && restaurant.cuisine.toLowerCase() !== options.cuisine.toLowerCase()) {
      const hasCuisineDish = allDishes().some((d) => d.restaurant_id === restaurant.id && d.name.toLowerCase().includes(options.cuisine!.toLowerCase()));
      if (!hasCuisineDish) return false;
    }
    if (query && !`${restaurant.name} ${restaurant.cuisine} ${restaurant.description}`.toLowerCase().includes(query)) return false;
    if (options.minRating !== undefined && restaurant.rating < options.minRating) return false;
    const delivery = travelMinutes(restaurant.lat, restaurant.lng, center.lat, center.lng);
    if (options.maxDeliveryMinutes !== undefined && delivery > options.maxDeliveryMinutes) return false;
    if (options.veg || options.jain || options.maxPrice) {
      return menuFor(restaurant.id).dishes.some((dish) => {
        if (options.veg && dish.veg_type === 'nonveg') return false;
        if (options.jain && !dish.jain_friendly) return false;
        if (options.maxPrice !== undefined && dish.price > options.maxPrice) return false;
        return true;
      });
    }
    return true;
  });
  const views = matches.map((restaurant) => {
    const menu = menuFor(restaurant.id);
    return {
      ...restaurant,
      description: sanitizeRestaurantDescription(restaurant.description),
      deliveryMinutes: travelMinutes(restaurant.lat, restaurant.lng, center?.lat, center?.lng),
      minPrice: menu.dishes.length ? Math.min(...menu.dishes.map((d) => d.price)) : 0,
      dietaryDishCount: menu.dishes.filter((d) => d.dietaryAllowed).length,
    };
  });
  return typeof options.limit === 'number' ? views.slice(0, options.limit) : views;
}

export interface MenuResult {
  restaurant: RestaurantView;
  dishes: DishView[];
}

function dishesFor(restaurant: Restaurant, user?: User): DishView[] {
  const center = user ? user.profile : CITY_CENTERS[restaurant.city];
  const deliveryMinutes = travelMinutes(restaurant.lat, restaurant.lng, center?.lat, center?.lng);
  return allDishes()
    .filter((dish) => dish.restaurant_id === restaurant.id)
    .map((dish) => {
      const reasons = user ? dishViolations(dish, user.profile) : [];
      return {
        ...dish,
        restaurantId: restaurant.id,
        restaurantName: restaurant.name,
        restaurantCity: restaurant.city,
        restaurantOpen: restaurant.is_open,
        cuisine: restaurant.cuisine,
        deliveryMinutes,
        dietaryAllowed: reasons.length === 0,
        reason: reasons.length ? reasons.join(', ') : null,
      };
    });
}

export function restaurantView(restaurant: Restaurant, user?: User): RestaurantView {
  const menu = dishesFor(restaurant, user);
  const center = user ? user.profile : CITY_CENTERS[restaurant.city];
  return {
    ...restaurant,
    description: sanitizeRestaurantDescription(restaurant.description),
    deliveryMinutes: travelMinutes(restaurant.lat, restaurant.lng, center?.lat, center?.lng),
    minPrice: menu.length ? Math.min(...menu.map((d) => d.price)) : 0,
    dietaryDishCount: menu.filter((d) => d.dietaryAllowed).length,
  };
}

export function getMenu(restaurantId: string, user?: User): MenuResult {
  const restaurant = getRestaurant(restaurantId);
  if (!restaurant) throw new CommerceError('NOT_FOUND', `Restaurant ${restaurantId} not found`);
  const dishes = dishesFor(restaurant, user);
  return { restaurant: restaurantView(restaurant, user), dishes };
}

export function clearCart(userId: string): CartResult {
  const cart = cartFor(userId);
  cart.items = [];
  cart.restaurantId = null;
  cart.updatedAt = new Date().toISOString();
  persist();
  return cartResult(userId, userFromId(userId)!);
}

export function dishById(id: string, user?: User): DishView | undefined {
  const dish = getDish(id);
  if (!dish) return undefined;
  return getMenu(dish.restaurant_id, user).dishes.find((d) => d.id === id);
}

export interface CartResult {
  cart: Cart;
  total: number;
  deliveryFee: number;
  grandTotal: number;
  etaMinutes: number;
  restaurantOpen: boolean;
  violations: string[];
}

export function cartResult(userId: string, user: User): CartResult {
  const cart = cartFor(userId);
  const total = cart.items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const etaMinutes = cart.items.length ? Math.max(...cart.items.map((item) => item.deliveryMinutes)) + 5 : 0;
  const restaurant = cart.restaurantId ? getRestaurant(cart.restaurantId) : undefined;
  const violations: string[] = [];
  for (const item of cart.items) {
    const reasons = dishViolations(item, user.profile);
    for (const reason of reasons) violations.push(`${item.name}: ${reason}`);
  }
  if (restaurant && !restaurant.is_open) violations.push(`${restaurant.name} is closed`);
  return {
    cart,
    total,
    deliveryFee: cart.items.length ? DELIVERY_FEE : 0,
    grandTotal: cart.items.length ? total + DELIVERY_FEE : 0,
    etaMinutes,
    restaurantOpen: restaurant?.is_open ?? true,
    violations,
  };
}

export function addToCart(
  userId: string,
  dishId: string,
  quantity: number,
  user: User,
  replace = false,
): CartResult {
  const dishView = dishById(dishId.toUpperCase(), user);
  if (!dishView) throw new CommerceError('NOT_FOUND', `Dish ${dishId} not found`);
  if (!dishView.restaurantOpen) throw new CommerceError('RESTAURANT_CLOSED', `${dishView.restaurantName} is closed`);
  if (quantity < 1 || quantity > 50) throw new CommerceError('INVALID_QUANTITY', 'Quantity must be 1-50');

  const reasons = dishViolations(dishView, user.profile);
  if (reasons.length) throw new CommerceError('CONSTRAINT_VIOLATION', `Cannot add ${dishView.name}: ${reasons.join(', ')}`, { reasons });

  const cart = cartFor(userId);
  if (cart.restaurantId && cart.restaurantId !== dishView.restaurantId) {
    throw new CommerceError('MIXED_RESTAURANTS', `Your cart has items from ${getRestaurant(cart.restaurantId)?.name}. Clear it first.`);
  }
  cart.restaurantId = dishView.restaurantId;
  const item: CartItem = {
    ...dishView,
    quantity,
    restaurantName: dishView.restaurantName,
    deliveryMinutes: dishView.deliveryMinutes,
  };
  const index = cart.items.findIndex((i) => i.id === dishId.toUpperCase());
  if (index >= 0) {
    if (replace) cart.items[index] = item;
    else cart.items[index].quantity += quantity;
  } else {
    cart.items.push(item);
  }
  cart.updatedAt = new Date().toISOString();
  persist();
  return cartResult(userId, user);
}

export interface PreviewResult {
  confirmationId: string;
  expiresAt: string;
  summary: string;
  cart: CartResult;
  requiresExplicitConfirmation: boolean;
  warning?: string;
}

export function previewOrder(userId: string, user: User): PreviewResult {
  const cart = cartResult(userId, user);
  if (!cart.cart.items.length) throw new CommerceError('EMPTY_CART', 'Cart is empty');
  if (!cart.restaurantOpen) throw new CommerceError('RESTAURANT_CLOSED', 'Restaurant is closed');
  if (cart.violations.length) throw new CommerceError('CONSTRAINT_VIOLATION', cart.violations.join('; '));
  const id = `CONF-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
  const confirmation: Confirmation = {
    id,
    userId,
    cartSnapshot: structuredClone(cart.cart),
    total: cart.grandTotal,
    expiresAt: Date.now() + CONFIRMATION_TTL_MS,
    used: false,
  };
  newConfirmation(confirmation);
  const summary = `${cart.cart.items.map((i) => `${i.quantity}x ${i.name}`).join(', ')} from ${getRestaurant(cart.cart.restaurantId!)?.name} — ₹${cart.grandTotal}, ETA ${cart.etaMinutes} min`;
  return {
    confirmationId: id,
    expiresAt: new Date(confirmation.expiresAt).toISOString(),
    summary,
    cart,
    requiresExplicitConfirmation: true,
    warning: cart.grandTotal >= HIGH_VALUE_THRESHOLD ? 'Total is ₹2,000 or more. Please confirm explicitly.' : undefined,
  };
}

export function placeOrder(userId: string, confirmationId: string, user: User): Order {
  if (!confirmationId) throw new CommerceError('MISSING_CONFIRMATION', 'A valid confirmation id is required');
  const confirmation = getConfirmation(confirmationId.trim().toUpperCase());
  if (!confirmation) throw new CommerceError('INVALID_CONFIRMATION', 'Unknown confirmation id');
  if (confirmation.userId !== userId) throw new CommerceError('INVALID_CONFIRMATION', 'Confirmation belongs to another user');
  if (confirmation.used) throw new CommerceError('CONFIRMATION_USED', 'Confirmation id has already been used');
  if (confirmation.expiresAt < Date.now()) throw new CommerceError('CONFIRMATION_EXPIRED', 'Confirmation id has expired');

  const restaurant = getRestaurant(confirmation.cartSnapshot.restaurantId!);
  if (!restaurant || !restaurant.is_open) throw new CommerceError('RESTAURANT_CLOSED', 'Restaurant is closed');

  const violations: string[] = [];
  for (const item of confirmation.cartSnapshot.items) {
    violations.push(...dishViolations(item, user.profile).map((v) => `${item.name}: ${v}`));
  }
  if (violations.length) throw new CommerceError('CONSTRAINT_VIOLATION', violations.join('; '));

  confirmation.used = true;
  const eta = Math.max(20, ...confirmation.cartSnapshot.items.map((i) => i.deliveryMinutes)) + 5;
  const id = `O${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const order: Order = {
    id,
    userId,
    confirmationId: confirmation.id,
    restaurantId: restaurant.id,
    items: structuredClone(confirmation.cartSnapshot.items),
    total: confirmation.total - DELIVERY_FEE,
    deliveryFee: DELIVERY_FEE,
    status: 'PLACED',
    etaMinutes: eta,
    events: [{ status: 'PLACED', at: now }],
    placedAt: now,
    address: `${user.profile.address}, ${user.profile.city}`,
  };
  newOrder(order);
  const cart = cartFor(userId);
  cart.items = [];
  cart.restaurantId = null;
  cart.updatedAt = now;
  persist();
  scheduleSimulator(order.id);
  return order;
}

const timers = new Map<string, NodeJS.Timeout[]>();

export function scheduleSimulator(orderId: string): void {
  const sequence: Array<{ status: OrderStatus; delay: number }> = [
    { status: 'ACCEPTED', delay: 8000 },
    { status: 'PREPARING', delay: 20000 },
    { status: 'OUT_FOR_DELIVERY', delay: 40000 },
    { status: 'DELIVERED', delay: 70000 },
  ];
  const scheduled: NodeJS.Timeout[] = [];
  for (const step of sequence) {
    const timer = setTimeout(() => {
      const order = getOrder(orderId);
      if (!order || order.status === 'CANCELLED' || order.status === 'DELIVERED') return;
      order.status = step.status;
      order.events.push({ status: step.status, at: new Date().toISOString() });
      persist();
    }, step.delay);
    timer.unref?.();
    scheduled.push(timer);
  }
  timers.set(orderId, scheduled);
}

export function trackOrder(orderId: string, userId: string): Order {
  const order = getOrder(orderId);
  if (!order) throw new CommerceError('NOT_FOUND', `Order ${orderId} not found`);
  if (order.userId !== userId) throw new CommerceError('FORBIDDEN', 'Order belongs to another user');
  return order;
}

export function cancelOrder(orderId: string, userId: string): Order {
  const order = trackOrder(orderId, userId);
  if (['DELIVERED', 'CANCELLED'].includes(order.status)) throw new CommerceError('INVALID_STATE', `Cannot cancel order in ${order.status} state`);
  order.status = 'CANCELLED';
  order.events.push({ status: 'CANCELLED', at: new Date().toISOString() });
  for (const timer of timers.get(orderId) ?? []) clearTimeout(timer);
  timers.delete(orderId);
  persist();
  return order;
}

export function userOrders(userId: string): Order[] {
  return ordersFor(userId);
}

export function estimateDeliveryMinutes(restaurantId: string, user: User): number {
  const restaurant = getRestaurant(restaurantId);
  if (!restaurant) throw new CommerceError('NOT_FOUND', `Restaurant ${restaurantId} not found`);
  return travelMinutes(restaurant.lat, restaurant.lng, user.profile.lat, user.profile.lng);
}
