import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createDb } from "../src/lib/db/client";
import { dishes, restaurants } from "../src/lib/db/schema";

const DATA_DIR = join(process.cwd(), "data", "twiggy_genie_v1");

async function main() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL required");
  const db = createDb(url);

  const rest = JSON.parse(readFileSync(join(DATA_DIR, "restaurants.json"), "utf8"));
  const dish = JSON.parse(readFileSync(join(DATA_DIR, "dishes.json"), "utf8"));
  if (rest.length !== 120 || dish.length !== 3000) {
    throw new Error(`Unexpected dataset size: ${rest.length} restaurants, ${dish.length} dishes`);
  }

  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS users (
      id uuid PRIMARY KEY, email text NOT NULL UNIQUE, password_hash text, name text NOT NULL,
      city text NOT NULL, address text NOT NULL, lat double precision NOT NULL, lng double precision NOT NULL,
      diet text NOT NULL DEFAULT 'veg', allergens text[] NOT NULL DEFAULT '{}', budget integer NOT NULL DEFAULT 500,
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS auth_tokens (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash text NOT NULL UNIQUE, kind text NOT NULL DEFAULT 'session',
      expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS auth_tokens_user_idx ON auth_tokens(user_id)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS restaurants (
      id text PRIMARY KEY, name text NOT NULL, city text NOT NULL, cuisine text NOT NULL,
      description text NOT NULL DEFAULT '', lat double precision NOT NULL, lng double precision NOT NULL,
      rating double precision NOT NULL DEFAULT 0, open_hours text NOT NULL DEFAULT '',
      is_open boolean NOT NULL DEFAULT true, price_band integer NOT NULL DEFAULT 1
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS restaurants_city_idx ON restaurants(city)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS restaurants_rating_idx ON restaurants(rating)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS dishes (
      id text PRIMARY KEY, restaurant_id text NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name text NOT NULL, veg_type text NOT NULL, jain_friendly boolean NOT NULL DEFAULT false,
      spice_level integer NOT NULL DEFAULT 0, allergens text[] NOT NULL DEFAULT '{}',
      price integer NOT NULL, prep_minutes integer NOT NULL DEFAULT 10, rating double precision NOT NULL DEFAULT 0
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS dishes_restaurant_idx ON dishes(restaurant_id)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS dishes_price_idx ON dishes(price)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS carts (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id text NOT NULL REFERENCES restaurants(id), status text NOT NULL DEFAULT 'active',
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS carts_one_active_per_user ON carts(user_id) WHERE status = 'active'`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS cart_items (
      id uuid PRIMARY KEY, cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE,
      dish_id text NOT NULL REFERENCES dishes(id), quantity integer NOT NULL,
      CONSTRAINT cart_items_quantity_positive CHECK (quantity > 0)
    )`);
  await db.execute(sql`CREATE UNIQUE INDEX IF NOT EXISTS cart_items_cart_dish_unique ON cart_items(cart_id, dish_id)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_confirmations (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      cart_id uuid NOT NULL REFERENCES carts(id) ON DELETE CASCADE, cart_hash text NOT NULL,
      restaurant_id text NOT NULL REFERENCES restaurants(id),
      subtotal integer NOT NULL, delivery_fee integer NOT NULL DEFAULT 0, tax integer NOT NULL DEFAULT 0,
      total integer NOT NULL, eta_min integer NOT NULL, expires_at timestamptz NOT NULL,
      used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS confirmations_user_expiry_idx ON order_confirmations(user_id, expires_at)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS orders (
      id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id text NOT NULL REFERENCES restaurants(id),
      confirmation_id uuid NOT NULL UNIQUE REFERENCES order_confirmations(id),
      status text NOT NULL DEFAULT 'PLACED', subtotal integer NOT NULL,
      delivery_fee integer NOT NULL DEFAULT 0, tax integer NOT NULL DEFAULT 0, total integer NOT NULL,
      eta_min integer NOT NULL, delivery_address text NOT NULL,
      delivery_lat double precision NOT NULL, delivery_lng double precision NOT NULL,
      placed_at timestamptz NOT NULL DEFAULT now(), accepted_at timestamptz, preparing_at timestamptz,
      out_for_delivery_at timestamptz, delivered_at timestamptz, cancelled_at timestamptz
    )`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS orders_user_placed_idx ON orders(user_id, placed_at)`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS order_items (
      id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      dish_id text NOT NULL REFERENCES dishes(id), name text NOT NULL,
      unit_price integer NOT NULL, quantity integer NOT NULL, line_total integer NOT NULL
    )`);

  await db.execute(sql`TRUNCATE order_items, orders, order_confirmations, cart_items, carts, auth_tokens, dishes, restaurants, users CASCADE`);
  await db.insert(restaurants).values(
    rest.map((r: any) => ({
      id: r.id, name: r.name, city: r.city, cuisine: r.cuisine, description: r.description,
      lat: r.lat, lng: r.lng, rating: r.rating, openHours: r.open_hours, isOpen: r.is_open, priceBand: r.price_band,
    })),
  );
  await db.insert(dishes).values(
    dish.map((d: any) => ({
      id: d.id, restaurantId: d.restaurant_id, name: d.name, vegType: d.veg_type,
      jainFriendly: d.jain_friendly, spiceLevel: d.spice_level, allergens: d.allergens,
      price: d.price, prepMinutes: d.prep_minutes, rating: d.rating,
    })),
  );
  console.log(`Seeded ${rest.length} restaurants and ${dish.length} dishes`);

  // Demo login for reviewers/testers: demo@twiggy.test / demo1234
  const bcrypt = await import("bcryptjs");
  const { users } = await import("../src/lib/db/schema");
  const demoId = randomUUID();
  await db.insert(users).values({
    id: demoId,
    email: "demo@twiggy.test",
    passwordHash: await bcrypt.hash("demo1234", 10),
    name: "Demo Foodie",
    city: "Bengaluru",
    address: "Indiranagar, Bengaluru",
    lat: 12.968,
    lng: 77.5871,
    diet: "veg",
    allergens: ["peanut"],
    budget: 500,
  });
  console.log("Seeded demo user demo@twiggy.test / demo1234");
  void randomUUID;
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
