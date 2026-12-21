import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Database, Dish, Restaurant, User, Cart, Order, Confirmation } from '../shared/types.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_DIR = path.resolve(__dirname, '../../data');
const STATE_DIR = path.resolve(__dirname, '../../.data');
const STATE_FILE = path.join(STATE_DIR, 'state.json');

const restaurants: Restaurant[] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'restaurants.json'), 'utf8'));
const dishes: Dish[] = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'dishes.json'), 'utf8'));

fs.mkdirSync(STATE_DIR, { recursive: true });

function emptyDb(): Database {
  return { users: {}, tokens: {}, carts: {}, orders: {}, confirmations: {} };
}

function loadDb(): Database {
  try {
    const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    return { ...emptyDb(), ...parsed };
  } catch {
    return emptyDb();
  }
}

export const db: Database = loadDb();
let saveTimer: NodeJS.Timeout | null = null;

export function persist(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(STATE_FILE, JSON.stringify(db, null, 2));
    } catch (error) {
      console.error('Failed to persist state', error);
    }
  }, 100);
}

export const CITY_CENTERS: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 },
  Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 },
  Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 },
  Pune: { lat: 18.5204, lng: 73.8567 },
};

export function hashPassword(password: string): string {
  return crypto.scryptSync(password, 'twiggy-genie-salt', 32).toString('hex');
}

export function createToken(): string {
  return `twg_${crypto.randomBytes(24).toString('hex')}`;
}

export function createUser(profile: User['profile'], password = crypto.randomBytes(8).toString('hex')): User {
  const id = `U${crypto.randomBytes(5).toString('hex')}`;
  const token = createToken();
  const user: User = {
    id,
    passwordHash: hashPassword(password),
    token,
    createdAt: new Date().toISOString(),
    profile,
  };
  db.users[id] = user;
  db.tokens[token] = id;
  db.carts[id] = { userId: id, restaurantId: null, items: [], updatedAt: new Date().toISOString() };
  persist();
  return user;
}

export function userFromId(id: string): User | undefined {
  return db.users[id];
}

export function userFromToken(token: string | undefined): User | null {
  if (!token) return null;
  const id = db.tokens[token];
  return id ? db.users[id] ?? null : null;
}

export function getRestaurant(id: string): Restaurant | undefined {
  return restaurants.find((r) => r.id === id);
}

export function getDish(id: string): Dish | undefined {
  return dishes.find((d) => d.id === id);
}

export function allRestaurants(): Restaurant[] {
  return restaurants;
}

export function allDishes(): Dish[] {
  return dishes;
}

export function cartFor(userId: string): Cart {
  if (!db.carts[userId]) {
    db.carts[userId] = { userId, restaurantId: null, items: [], updatedAt: new Date().toISOString() };
  }
  return db.carts[userId];
}

export function newConfirmation(confirmation: Confirmation): void {
  db.confirmations[confirmation.id] = confirmation;
  persist();
}

export function getConfirmation(id: string): Confirmation | undefined {
  return db.confirmations[id];
}

export function newOrder(order: Order): void {
  db.orders[order.id] = order;
  persist();
}

export function getOrder(id: string): Order | undefined {
  return db.orders[id];
}

export function ordersFor(userId: string): Order[] {
  return Object.values(db.orders).filter((o) => o.userId === userId);
}

export function travelMinutes(restaurantLat: number, restaurantLng: number, userLat?: number, userLng?: number): number {
  const toLat = userLat ?? CITY_CENTERS.Bengaluru.lat;
  const toLng = userLng ?? CITY_CENTERS.Bengaluru.lng;
  const dLat = (toLat - restaurantLat) * 111;
  const dLng = (toLng - restaurantLng) * 111 * Math.cos(((toLat + restaurantLat) / 2) * (Math.PI / 180));
  const km = Math.sqrt(dLat * dLat + dLng * dLng);
  return Math.max(5, Math.round(km * 4 + 6));
}

export { STATE_DIR };
