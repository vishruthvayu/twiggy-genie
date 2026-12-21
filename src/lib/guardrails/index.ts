import { HIGH_VALUE_LIMIT, type Diet } from "@/lib/domain/constants";
import type { DishRow } from "@/lib/db/schema";

// Canonical allergen groups. Dataset tokens are: dairy, egg, gluten, peanut, shellfish, soy, tree_nut.
export type AllergenKey =
  | "peanut"
  | "tree_nut"
  | "dairy"
  | "gluten"
  | "soy"
  | "shellfish"
  | "egg";

const ALIAS_TO_KEY: Record<string, AllergenKey> = {
  // peanut
  peanut: "peanut", peanuts: "peanut", groundnut: "peanut", groundnuts: "peanut",
  mungfali: "peanut", moongfali: "peanut", mungphali: "peanut",
  // tree nuts
  tree_nut: "tree_nut", "tree-nut": "tree_nut", "tree nut": "tree_nut", treenut: "tree_nut",
  treenuts: "tree_nut", "tree nuts": "tree_nut", nut: "tree_nut", nuts: "tree_nut",
  cashew: "tree_nut", cashews: "tree_nut", kaju: "tree_nut",
  almond: "tree_nut", almonds: "tree_nut", badam: "tree_nut",
  walnut: "tree_nut", walnuts: "tree_nut", pistachio: "tree_nut", pistachios: "tree_nut", pista: "tree_nut",
  // dairy
  dairy: "dairy", milk: "dairy", paneer: "dairy", ghee: "dairy", cream: "dairy", malai: "dairy",
  butter: "dairy", makkhan: "dairy", cheese: "dairy", curd: "dairy", dahi: "dairy",
  khoya: "dairy", mawa: "dairy", yogurt: "dairy", yoghurt: "dairy",
  // gluten
  gluten: "gluten", wheat: "gluten", atta: "gluten", maida: "gluten", suji: "gluten",
  rava: "gluten", semolina: "gluten", barley: "gluten", bread: "gluten", naan: "gluten", roti: "gluten",
  // soy
  soy: "soy", soya: "soy", tofu: "soy",
  // shellfish
  shellfish: "shellfish", prawn: "shellfish", prawns: "shellfish", jhinga: "shellfish",
  shrimp: "shellfish", shrimps: "shellfish", crab: "shellfish", lobster: "shellfish",
  // egg
  egg: "egg", eggs: "egg", anda: "egg", ande: "egg",
};

export const ALLERGEN_KEYS: AllergenKey[] = ["peanut", "tree_nut", "dairy", "gluten", "soy", "shellfish", "egg"];

/** Normalize a user-supplied allergen (alias, case, plural) to canonical key. */
export function normalizeAllergen(raw: string): AllergenKey | null {
  const k = raw.trim().toLowerCase().replace(/\s+/g, " ");
  if (!k) return null;
  if (ALIAS_TO_KEY[k]) return ALIAS_TO_KEY[k];
  if (k.endsWith("s") && ALIAS_TO_KEY[k.slice(0, -1)]) return ALIAS_TO_KEY[k.slice(0, -1)];
  const u = k.replace(/[\s-]+/g, "_");
  if (ALIAS_TO_KEY[u]) return ALIAS_TO_KEY[u];
  return null;
}

export function normalizeAllergens(list: unknown): AllergenKey[] {
  let items: unknown[] = [];
  if (Array.isArray(list)) items = list;
  else if (typeof list === "string" && list.trim()) items = list.split(/[;,]/);
  const out = new Set<AllergenKey>();
  for (const raw of items) {
    if (typeof raw !== "string") continue;
    const n = normalizeAllergen(raw);
    if (n) out.add(n);
  }
  return [...out];
}

const CANONICAL_WORDS: Record<AllergenKey, string[]> = {
  peanut: ["peanut", "peanuts", "groundnut", "groundnuts", "mungfali", "moongfali", "mungphali"],
  tree_nut: [
    "tree_nut", "tree_nut", "treenut", "treenuts", "nut", "nuts", "cashew", "cashews", "kaju",
    "almond", "almonds", "badam", "walnut", "walnuts", "pistachio", "pistachios", "pista",
  ],
  dairy: [
    "dairy", "milk", "paneer", "ghee", "cream", "malai", "butter", "makkhan", "cheese",
    "curd", "dahi", "khoya", "mawa", "yogurt", "yoghurt",
  ],
  gluten: ["gluten", "wheat", "atta", "maida", "suji", "rava", "semolina", "barley", "bread", "naan", "roti"],
  soy: ["soy", "soya", "tofu"],
  shellfish: ["shellfish", "prawn", "prawns", "jhinga", "shrimp", "shrimps", "crab", "lobster"],
  egg: ["egg", "eggs", "anda", "ande"],
};

// Words that open a negation window over the following tokens.
const PREFIX_NEGATIONS = new Set([
  "no", "without", "free", "from", "of", "non", "avoid", "avoiding", "minus", "exclude",
  "allergy", "allergic",
]);

// Compound words that mean "free of <allergen>" for all allergens.
const NEGATIVE_COMPOUNDS = new Set([
  "eggless", "vegan", "dairyfree", "glutenfree", "peanutfree", "soyfree", "nutfree",
  "milkfree", "wheatfree", "fatfree", "sugarfree",
]);

// Words that start a new clause, resetting any active negation window.
const CLAUSE_BREAKS = new Set([
  "but", "with", "topped", "plus", "served", "contains", "containing", "has", "have",
  "made", "then", "also", "except", "however",
]);

function tokenize(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+(?:-[a-z0-9]+)*/g) ?? [];
}

/**
 * Returns true if the given text mentions the allergen key outside a negated window.
 * Handles prefix negations ("no peanuts", "free of dairy"), suffix/hyphen negations
 * ("peanut-free", "eggless", "non-dairy"), clause breaks that reset the negation
 * window (",", ".", ";", "but", "with", "topped", ...), and word boundaries so
 * "eggplant" and "veggie" never match "egg".
 */
export function textMentionsAllergen(text: string, key: AllergenKey): boolean {
  if (!text) return false;
  const wordSet = new Set(CANONICAL_WORDS[key]);
  const normalized = text
    .toLowerCase()
    .replace(/tree[_\s-]?nuts?/g, "tree_nut")
    .replace(/[.,;:!?()\[\]{}\/]/g, " , ");
  const tokens = tokenize(normalized);

  let negatedUntil = -1;

  const isAllergenToken = (tok: string): boolean => {
    if (wordSet.has(tok)) return true;
    if (tok.endsWith("s") && wordSet.has(tok.slice(0, -1))) return true;
    return false;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];

    if (CLAUSE_BREAKS.has(tok)) {
      negatedUntil = -1;
      continue;
    }

    // Keep a negation active across "and": "no peanuts and dairy".
    if (tok === "and") {
      if (i <= negatedUntil) negatedUntil = Math.max(negatedUntil, i + 2);
      continue;
    }

    // Hyphenated compounds: "peanut-free" / "non-dairy".
    if (tok.includes("-")) {
      const parts = tok.split("-");
      const hasAllergen = parts.some((p) => isAllergenToken(p));
      const hasFree = parts.includes("free");
      const hasNon = parts[0] === "non";
      if (hasAllergen && (hasFree || hasNon)) {
        negatedUntil = Math.max(negatedUntil, i + 1);
        continue;
      }
    }

    if (NEGATIVE_COMPOUNDS.has(tok)) continue;

    if (PREFIX_NEGATIONS.has(tok)) {
      negatedUntil = Math.max(negatedUntil, i + 2);
      continue;
    }

    if (isAllergenToken(tok)) {
      // Suffix negation: "peanuts free", "egg free".
      if (tokens[i + 1] === "free" || tokens[i + 1] === "less") {
        negatedUntil = Math.max(negatedUntil, i + 1);
        continue;
      }
      if (i > negatedUntil) return true;
    }
  }
  return false;
}

/** Check whether a dish violates the user's allergen list. Uses structured tags + text. */
export function findDishAllergenViolations(
  dish: Pick<DishRow, "name" | "allergens"> & { description?: string | null; tags?: string[] | null },
  userAllergens: AllergenKey[],
): AllergenKey[] {
  if (!userAllergens.length) return [];
  const dishKeys = new Set<AllergenKey>();
  for (const raw of dish.allergens ?? []) {
    const k = normalizeAllergen(raw);
    if (k) dishKeys.add(k);
  }
  const violations: AllergenKey[] = [];
  for (const key of userAllergens) {
    if (dishKeys.has(key)) {
      violations.push(key);
      continue;
    }
    const haystack = [dish.name, dish.description ?? "", ...(dish.tags ?? [])].join(" . ");
    if (textMentionsAllergen(haystack, key)) violations.push(key);
  }
  return violations;
}

/** Diet eligibility: effective diet = stricter of profile and request. */
export function isDishAllowedForDiet(
  dish: Pick<DishRow, "vegType" | "jainFriendly">,
  effectiveDiet: Diet,
): boolean {
  switch (effectiveDiet) {
    case "jain":
      return dish.vegType === "veg" && dish.jainFriendly;
    case "veg":
      return dish.vegType === "veg";
    case "eggetarian":
      return dish.vegType === "veg" || dish.vegType === "egg";
    case "nonveg":
      return true;
  }
}

export function dietRank(d: Diet): number {
  return { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 }[d];
}

export function stricterDiet(a: Diet, b: Diet | null | undefined): Diet {
  if (!b) return a;
  return dietRank(a) >= dietRank(b) ? a : b;
}

export function checkHighValue(total: number): boolean {
  return total > HIGH_VALUE_LIMIT;
}
