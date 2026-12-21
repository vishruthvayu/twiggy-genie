import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "../src/lib/db/schema";
import type { Db } from "../src/lib/db/client";

const DATA_DIR = join(process.cwd(), "data", "twiggy_genie_v1");

const DDL = `
CREATE TABLE users (
  id uuid PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text, name text NOT NULL,
  city text NOT NULL, address text NOT NULL, lat double precision NOT NULL, lng double precision NOT NULL,
  diet text NOT NULL DEFAULT 'veg', allergens text[] NOT NULL DEFAULT '{}', budget integer NOT NULL DEFAULT 500,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE auth_tokens (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE, kind text NOT NULL DEFAULT 'session',
  expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE restaurants (
  id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
  description text NOT NULL DEFAULT '', lat double precision NOT NULL, lng double precision NOT NULL,
  rating double precision NOT NULL DEFAULT 0, open_hours text NOT NULL DEFAULT '',
  is_open boolean NOT NULL DEFAULT true, price_band integer NOT NULL DEFAULT 1
);
CREATE TABLE dishes (
  id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name text NOT NULL, veg_type text NOT NULL, jain_friendly boolean NOT NULL DEFAULT false,
  spice_level integer NOT NULL DEFAULT 0, allergens text[] NOT NULL DEFAULT '{}',
  price integer NOT NULL, prep_minutes integer NOT NULL DEFAULT 10, rating double precision NOT NULL DEFAULT 0
);
CREATE TABLE carts (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id), status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX carts_one_active_per_user ON carts(user_id) WHERE status = 'active';
CREATE TABLE cart_items (
  id uuid PRIMARY KEY, cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id), quantity integer NOT NULL,
  CONSTRAINT cart_items_quantity_positive CHECK (quantity > 0)
);
CREATE UNIQUE INDEX cart_items_cart_dish_unique ON cart_items(cart_id, dish_id);
CREATE TABLE order_confirmations (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE, cart_hash text NOT NULL,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  subtotal integer NOT NULL, delivery_fee integer NOT NULL DEFAULT 0, tax integer NOT NULL DEFAULT 0,
  total integer NOT NULL, eta_min integer NOT NULL, expires_at timestamptz NOT NULL,
  used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE orders (
  id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  restaurant_id text NOT NULL REFERENCES restaurants(id),
  confirmation_id uuid NOT NULL UNIQUE REFERENCES order_confirmations(id),
  status text NOT NULL DEFAULT 'PLACED', subtotal integer NOT NULL,
  delivery_fee integer NOT NULL DEFAULT 0, tax integer NOT NULL DEFAULT 0, total integer NOT NULL,
  eta_min integer NOT NULL, delivery_address text NOT NULL,
  delivery_lat double precision NOT NULL, delivery_lng double precision NOT NULL,
  placed_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, preparing_at timestamptz,
  out_for_delivery_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz
);
CREATE TABLE order_items (
  id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  dish_id text NOT NULL REFERENCES dishes(id), name text NOT NULL,
  unit_price integer NOT NULL, quantity integer NOT NULL, line_total integer NOT NULL
);
`;

let cachedDb: Db | null = null;

export async function createTestDb(): Promise<Db> {
  if (cachedDb) return cachedDb;
  const client = new PGlite();
  await client.exec(DDL);
  const db = drizzle(client, { schema }) as unknown as Db;
  const rest = JSON.parse(readFileSync(join(DATA_DIR, "restaurants.json"), "utf8"));
  const dish = JSON.parse(readFileSync(join(DATA_DIR, "dishes.json"), "utf8"));
  for (const r of rest) {
    await db.execute(sql`
      INSERT INTO restaurants (id,name,city,cuisine,description,lat,lng,rating,open_hours,is_open,price_band)
      VALUES (${r.id},${r.name},${r.city},${r.cuisine},${r.description},${r.lat},${r.lng},${r.rating},${r.open_hours},${r.is_open},${r.price_band})
    `);
  }
  const { dishes } = await import("../src/lib/db/schema");
  const mapped = dish.map((d: Record<string, unknown>) => ({
    id: d.id as string,
    restaurantId: d.restaurant_id as string,
    name: d.name as string,
    vegType: d.veg_type as string,
    jainFriendly: d.jain_friendly as boolean,
    spiceLevel: d.spice_level as number,
    allergens: d.allergens as string[],
    price: d.price as number,
    prepMinutes: d.prep_minutes as number,
    rating: d.rating as number,
  }));
  for (let i = 0; i < mapped.length; i += 500) {
    await db.insert(dishes).values(mapped.slice(i, i + 500));
  }
  cachedDb = db;
  return db;
}
