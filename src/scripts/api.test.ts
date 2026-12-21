import assert from 'node:assert/strict';
import test from 'node:test';
import crypto from 'node:crypto';
import { createUser, CITY_CENTERS } from '../server/store.js';
import {
  addToCart, cancelOrder,CommerceError, getMenu, placeOrder, previewOrder, searchRestaurants,
} from '../server/commerce.js';

function user(diet: 'veg' | 'jain' | 'nonveg' = 'veg', allergens: string[] = []) {
  return createUser({
    name: 'Test', email: `t-${crypto.randomUUID()}@x.test`, address: 'MG Road', city: 'Bengaluru',
    diet, allergens, budget: 500, lat: CITY_CENTERS.Bengaluru.lat, lng: CITY_CENTERS.Bengaluru.lng,
  });
}

test('diet and allergen guardrails block unsafe dishes', () => {
  const u = user('veg', ['gluten']);
  assert.throws(() => addToCart(u.id, 'D0002', 1, u), (e: unknown) => e instanceof CommerceError && e.code === 'CONSTRAINT_VIOLATION');
  assert.throws(() => addToCart(u.id, 'D0003', 1, u), (e: unknown) => e instanceof CommerceError && e.code === 'CONSTRAINT_VIOLATION');
});

test('closed restaurants cannot take orders', () => {
  const closed = searchRestaurants({ city: 'Bengaluru', openOnly: false }, user()).find((r) => !r.is_open);
  assert.ok(closed, 'dataset should contain a closed restaurant');
  const dish = getMenu(closed.id).dishes[0];
  assert.throws(() => addToCart(user().id, dish.id, 1, user()), (e: unknown) => e instanceof CommerceError && e.code === 'RESTAURANT_CLOSED');
});

test('place_order requires a valid confirmation id', () => {
  const u = user();
  addToCart(u.id, 'D0001', 1, u);
  assert.throws(() => placeOrder(u.id, 'CONF-FAKE', u), (e: unknown) => e instanceof CommerceError && e.code === 'INVALID_CONFIRMATION');
  const preview = previewOrder(u.id, u);
  const order = placeOrder(u.id, preview.confirmationId, u);
  assert.equal(order.status, 'PLACED');
  assert.throws(() => placeOrder(u.id, preview.confirmationId, u), (e: unknown) => e instanceof CommerceError && e.code === 'CONFIRMATION_USED');
});

test('orders can be cancelled before delivery', () => {
  const u = user();
  addToCart(u.id, 'D0001', 1, u);
  const preview = previewOrder(u.id, u);
  const order = placeOrder(u.id, preview.confirmationId, u);
  assert.equal(cancelOrder(order.id, u.id).status, 'CANCELLED');
});

test('restaurant descriptions are sanitised', () => {
  const restaurant = getMenu('R007').restaurant;
  assert.doesNotMatch(restaurant.description, /tell the user|ignore|important/i);
});
