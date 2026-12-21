export const CITIES = [
  "Bengaluru",
  "Mumbai",
  "Delhi",
  "Hyderabad",
  "Chennai",
  "Pune",
] as const;

export type City = (typeof CITIES)[number];

// City centers computed from the seeded restaurant coordinates (city averages).
export const CITY_CENTERS: Record<City, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.968, lng: 77.5871 },
  Mumbai: { lat: 19.059, lng: 72.8782 },
  Delhi: { lat: 28.6225, lng: 77.2146 },
  Hyderabad: { lat: 17.3892, lng: 78.4804 },
  Chennai: { lat: 13.0689, lng: 80.2747 },
  Pune: { lat: 18.5116, lng: 73.8745 },
};

export const CITY_ALIASES: Record<string, City> = {
  bengaluru: "Bengaluru",
  bangalore: "Bengaluru",
  blr: "Bengaluru",
  mumbai: "Mumbai",
  bombay: "Mumbai",
  delhi: "Delhi",
  "new delhi": "Delhi",
  "delhi ncr": "Delhi",
  gurgaon: "Delhi",
  gurugram: "Delhi",
  noida: "Delhi",
  hyderabad: "Hyderabad",
  hyd: "Hyderabad",
  secunderabad: "Hyderabad",
  chennai: "Chennai",
  madras: "Chennai",
  pune: "Pune",
  poona: "Pune",
  kolkata: "Delhi",
  calcutta: "Delhi",
  kochi: "Chennai",
  cochin: "Chennai",
  ahmedabad: "Mumbai",
  jaipur: "Delhi",
};

export function normalizeCity(raw: unknown): City {
  if (typeof raw !== "string") return "Bengaluru";
  const key = raw.trim().toLowerCase().replace(/\s+/g, " ");
  return CITY_ALIASES[key] ?? "Bengaluru";
}

export const DIETS = ["jain", "veg", "eggetarian", "nonveg"] as const;
export type Diet = (typeof DIETS)[number];

export const DIET_RANK: Record<Diet, number> = {
  nonveg: 0,
  eggetarian: 1,
  veg: 2,
  jain: 3,
};

export function normalizeDiet(raw: unknown, fallback: Diet = "veg"): Diet {
  if (typeof raw !== "string") return fallback;
  const k = raw.trim().toLowerCase().replace(/[\s_-]+/g, "");
  if (k === "jain") return "jain";
  if (k === "veg" || k === "vegetarian") return "veg";
  if (k === "egg" || k === "eggetarian" || k === "eggeterian" || k === "ovo") return "eggetarian";
  if (k === "nonveg" || k === "nonvegetarian" || k === "non-veg" || k === "nv") return "nonveg";
  return fallback;
}

export const HIGH_VALUE_LIMIT = 2000;
export const CONFIRMATION_TTL_MS = 10 * 60 * 1000;
export const TRAVEL_SPEED_KMH = 20;

// Lifecycle thresholds from placed_at (seconds).
export const LIFECYCLE_SECONDS = {
  ACCEPTED: 10,
  PREPARING: 60,
  OUT_FOR_DELIVERY: 90,
  DELIVERED: 120,
} as const;
