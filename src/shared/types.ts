export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg' | 'non-veg';
export type VegType = 'veg' | 'egg' | 'nonveg';

export interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

export interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface UserProfile {
  name: string;
  email: string;
  address: string;
  city: string;
  diet: Diet;
  allergens: string[];
  budget: number;
  default_budget?: number;
  lat?: number;
  lng?: number;
}

export interface User {
  id: string;
  passwordHash: string;
  token: string;
  createdAt: string;
  profile: UserProfile;
}

export interface CartItem extends Dish {
  quantity: number;
  deliveryMinutes: number;
  restaurantName: string;
}

export interface Cart {
  userId: string;
  restaurantId: string | null;
  items: CartItem[];
  updatedAt: string;
}

export type OrderStatus = 'PLACED' | 'ACCEPTED' | 'PREPARING' | 'OUT_FOR_DELIVERY' | 'DELIVERED' | 'CANCELLED';

export interface OrderEvent {
  status: OrderStatus;
  at: string;
}

export interface Order {
  id: string;
  userId: string;
  confirmationId: string;
  restaurantId: string;
  items: CartItem[];
  total: number;
  deliveryFee: number;
  status: OrderStatus;
  etaMinutes: number;
  events: OrderEvent[];
  placedAt: string;
  address: string;
}

export interface Confirmation {
  id: string;
  userId: string;
  cartSnapshot: Cart;
  total: number;
  expiresAt: number;
  used: boolean;
}

export interface Database {
  users: Record<string, User>;
  tokens: Record<string, string>;
  carts: Record<string, Cart>;
  orders: Record<string, Order>;
  confirmations: Record<string, Confirmation>;
}

export interface DishView extends Dish {
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantOpen: boolean;
  cuisine: string;
  deliveryMinutes: number;
  dietaryAllowed: boolean;
  reason: string | null;
}

export interface RestaurantView extends Restaurant {
  deliveryMinutes: number;
  minPrice: number;
  dietaryDishCount: number;
  description: string;
}
