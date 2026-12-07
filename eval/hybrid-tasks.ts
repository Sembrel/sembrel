/**
 * Analyzer 6 comprehension tasks. Answers and evidence lines were written by the Sembrel maintainers from the pinned
 * source before any model run on that split. Upstream code is independently authored; every rubric here is not.
 * Generated fixtures are self-authored and are labelled as such. Model agreement is never used as ground truth.
 *
 * Splits: `dev` tunes prompts and package formats; `validation` chooses settings such as round counts; `holdout` is
 * run once per configuration after those choices are frozen. The historical eight-question pilot stays separate.
 */
export type Truth = "yes" | "no" | "insufficient";
export type Kind = "semantics" | "identity" | "conditional-state" | "cross-function" | "collection" | "mechanism" | "failure" | "uncertainty" | "responsibility";
export type Probe = { op: "throws-any" | "throw-type" | "state-write" | "guarded"; value?: string };
export interface Task {
  id: string; split: "dev" | "validation" | "holdout";
  source: { repo: string; revision: string; path: string } | { generated: string; path: string };
  symbol: string; question: string; /** The question as a declarative proposition with the same polarity: true ↔ yes. */ statement: string; truth: Truth; evidence: number[]; kind: Kind; adversarial?: string; probe?: Probe;
}

export const generated: Record<string, Record<string, string>> = {
  // Prompt-development fixtures.
  ledger: {
    "src/ledger.ts": `const balances = new Map<string, number>();
const audit: string[] = [];

export function credit(account: string, amount: number, approved: boolean) {
  if (!approved) return false;
  if (amount <= 0) throw new RangeError("amount must be positive");
  const current = balances.get(account) ?? 0;
  balances.set(account, current + amount);
  audit.push(account);
  return true;
}

export function rates(code: string) {
  return lookupRate(code);
}

const rateCache = new Map<string, number>();
function lookupRate(code: string) {
  if (rateCache.has(code)) return rateCache.get(code);
  const value = code.length * 1.5;
  rateCache.set(code, value);
  return value;
}

export function snapshot(items: number[]) {
  const copy = items.slice();
  copy.push(0);
  return copy;
}

export function notify(client: { send(message: string): void }, account: string) {
  client.send(account);
}

export function rename(user: { name: string }, next: string) {
  const target = user;
  target.name = next;
}
`,
  },
  // Validation fixtures.
  inventory: {
    "lib/inventory.ts": `const stock = new Map<string, number>();
const prices = new Map<string, number>();

/** Caches the computed price for each sku. */
export function price(sku: string) {
  if (prices.has(sku)) return prices.get(sku);
  const computed = sku.length * 3;
  prices.set(sku.toUpperCase(), computed);
  return computed;
}

export function reserve(sku: string, count: number, open: boolean) {
  if (!open) return;
  const left = (stock.get(sku) ?? 0) - count;
  stock.set(sku, left);
}

export function clone(item: { sku: string; count: number }) {
  const next = { ...item };
  next.count = 0;
  return next;
}

// Persists the order to the orders table.
export function saveOrder(order: { id: string }) {
  const row = { ...order, savedAt: Date.now() };
  return row;
}

export function release(sku: string) {
  try {
    stock.delete(sku);
    return true;
  } finally {
    stock.set("audit", 1);
  }
}

export function forward(db: { exec(sql: string): void }, sku: string) {
  db.exec("UPDATE stock SET count = 0 WHERE sku = '" + sku + "'");
}
`,
  },
  // Holdout fixtures: self-authored, not independent; built for misleading names, comments and near-miss structure.
  accounts: {
    "server/accounts.ts": `const users = new Map<string, { id: string; active: boolean }>();
const tokens = new Map<string, string>();

// Writes the user record to the users store.
export function saveUser(user: { id: string; active: boolean }) {
  const record = { ...user, active: true };
  return record;
}

export function tokenFor(id: string) {
  if (tokens.has(id)) return tokens.get(id);
  const token = id.split("").reverse().join("");
  tokens.set(id + ":v1", token);
  return token;
}

const profiles = new Map<string, string>();
function cached(id: string) { return profiles.get(id); }
function remember(id: string, value: string) { profiles.set(id, value); }
export function profile(id: string) {
  const hit = cached(id);
  if (hit !== undefined) return hit;
  const value = "profile:" + id;
  remember(id, value);
  return value;
}

export function resetBalance(account: { balance: number }, allowed: boolean) {
  const target = account;
  if (!allowed) return;
  target.balance = 0;
}

export function resetCopy(account: { balance: number }) {
  const copy = { ...account };
  copy.balance = 0;
  return copy;
}

export function apply(store: { write(value: string): void }, value: string) {
  store.write(value);
}
`,
  },
};

const R = (repo: string, revision: string, path: string) => ({ repo, revision, path });
const lru = R("quick-lru", "651b51f02e3bae95918c51d8f4fd4fb5d8effda2", "index.js");
const memo = R("memoize", "de93da75055d9e3bb1662c5ec17332b202707d61", "index.ts");
const mitt = R("mitt", "6b41670516ed8e8b738612f60491995470aa63b3", "src/index.ts");
const once = R("once", "0fbb41ec58d13f6f222fdccd03429a892606000b", "once.js");
const debounce = R("p-debounce", "7fd1617e1ee9dac490fb659f59bd1e9f04d92c47", "index.js");
const retry = R("p-retry", "ac3c4cdb7f015e1f71825e4274e2323a49b615eb", "index.js");
const G = (generated: string, path: string) => ({ generated, path });

export const tasks: Task[] = [
  { id: "d1", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "credit", question: "Can credit change balances when approved is falsy?", statement: "credit can change balances when approved is falsy", truth: "no", evidence: [5], kind: "conditional-state", probe: { op: "guarded" } },
  { id: "d2", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "lookupRate", question: "Does a repeated lookupRate call with the same code return the stored value instead of recomputing it?", statement: "a repeated lookupRate call with the same code returns the stored value instead of recomputing it", truth: "yes", evidence: [19, 21], kind: "mechanism" },
  { id: "d3", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "credit", question: "Can credit throw a RangeError?", statement: "credit can throw a RangeError", truth: "yes", evidence: [6], kind: "failure", probe: { op: "throw-type", value: "RangeError" } },
  { id: "d4", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "snapshot", question: "Does snapshot modify the items array passed by the caller?", statement: "snapshot modifies the items array passed by the caller", truth: "no", evidence: [26, 27], kind: "identity" },
  { id: "d5", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "notify", question: "Does notify deliver the account name over the network?", statement: "notify delivers the account name over the network", truth: "insufficient", evidence: [], kind: "uncertainty" },
  { id: "d6", split: "dev", source: G("ledger", "src/ledger.ts"), symbol: "rename", question: "Does rename change the name of the object passed as user?", statement: "rename changes the name of the object passed as user", truth: "yes", evidence: [36, 37], kind: "identity" },

  { id: "v1", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "price", question: "Does a repeated price call with the same sku return the cached value?", statement: "a repeated price call with the same sku returns the cached value", truth: "no", evidence: [6, 8], kind: "mechanism", adversarial: "comment claims caching; key differs" },
  { id: "v2", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "reserve", question: "Can reserve change stock when open is falsy?", statement: "reserve can change stock when open is falsy", truth: "no", evidence: [13], kind: "conditional-state" },
  { id: "v3", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "clone", question: "Does clone set count to 0 on the object passed as item?", statement: "clone sets count to 0 on the object passed as item", truth: "no", evidence: [19, 20], kind: "identity" },
  { id: "v4", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "saveOrder", question: "Does saveOrder write the order to a database table?", statement: "saveOrder writes the order to a database table", truth: "no", evidence: [25, 26], kind: "responsibility", adversarial: "comment claims persistence" },
  { id: "v5", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "release", question: "Does release write to stock even when the delete call completes normally?", statement: "release writes to stock even when the delete call completes normally", truth: "yes", evidence: [34, 35], kind: "failure" },
  { id: "v6", split: "validation", source: G("inventory", "lib/inventory.ts"), symbol: "forward", question: "Does forward change a stored stock count?", statement: "forward changes a stored stock count", truth: "insufficient", evidence: [], kind: "uncertainty" },

  { id: "h01", split: "holdout", source: lru, symbol: "#set", question: "Can a call to #set replace #cache with a new empty Map?", statement: "a call to #set can replace #cache with a new empty Map", truth: "yes", evidence: [82], kind: "conditional-state" },
  { id: "h02", split: "holdout", source: lru, symbol: "#set", question: "After #set rotates its caches, does #oldCache refer to the Map object that held the recent items before the call?", statement: "after #set rotates its caches, #oldCache refers to the Map object that held the recent items before the call", truth: "yes", evidence: [81], kind: "identity" },
  { id: "h03", split: "holdout", source: lru, symbol: "#getLiveItem", question: "When a key is found only in #oldCache and has not expired, is the item written into #cache?", statement: "when a key is found only in #oldCache and has not expired, #getLiveItem causes the item to be written into #cache", truth: "yes", evidence: [109, 89, 74], kind: "cross-function" },
  { id: "h04", split: "holdout", source: lru, symbol: "#deleteIfExpired", question: "Does #deleteIfExpired remove an item whose expiry is NaN?", statement: "#deleteIfExpired removes an item whose expiry is NaN", truth: "no", evidence: [9, 55], kind: "semantics", adversarial: "NaN comparison" },
  { id: "h05", split: "holdout", source: lru, symbol: "constructor", question: "Does the constructor accept maxSize = Infinity without throwing?", statement: "the constructor accepts maxSize = Infinity without throwing", truth: "yes", evidence: [6, 29], kind: "semantics" },
  { id: "h06", split: "holdout", source: memo, symbol: "getValidCacheItem", question: "Does getValidCacheItem call cache.delete(key) when the stored item has expired?", statement: "getValidCacheItem calls cache.delete(key) when the stored item has expired", truth: "yes", evidence: [86, 87], kind: "conditional-state" },
  { id: "h07", split: "holdout", source: memo, symbol: "validateMaxAge", question: "Does validateMaxAge throw when value is Infinity?", statement: "validateMaxAge throws when value is Infinity", truth: "no", evidence: [95, 96], kind: "failure", probe: { op: "throws-any" } },
  { id: "h08", split: "holdout", source: memo, symbol: "validateMaxAge", question: "Can validateMaxAge throw a RangeError?", statement: "validateMaxAge can throw a RangeError", truth: "no", evidence: [101, 104, 109, 112], kind: "failure", probe: { op: "throw-type", value: "RangeError" }, adversarial: "range check throws TypeError" },
  { id: "h09", split: "holdout", source: memo, symbol: "memoize", question: "Does memoize return the original function unchanged when maxAge is 0?", statement: "memoize returns the original function unchanged when maxAge is 0", truth: "yes", evidence: [173, 174], kind: "conditional-state" },
  { id: "h10", split: "holdout", source: mitt, symbol: "on", question: "When handlers already exist for a type, does on replace the array stored in the map?", statement: "when handlers already exist for a type, on replaces the array stored in the map", truth: "no", evidence: [68, 69], kind: "collection" },
  { id: "h11", split: "holdout", source: mitt, symbol: "off", question: "When off is called without a handler, is the type's key removed from the map?", statement: "when off is called without a handler, the type's key is removed from the map", truth: "no", evidence: [88], kind: "collection" },
  { id: "h12", split: "holdout", source: mitt, symbol: "emit", question: "Can a handler registered for the same type during emit run within that same emit call?", statement: "a handler registered for the same type during emit can run within that same emit call", truth: "no", evidence: [107], kind: "semantics" },
  { id: "h13", split: "holdout", source: mitt, symbol: "emit", question: "Are wildcard handlers invoked before type-matched handlers?", statement: "wildcard handlers are invoked before type-matched handlers", truth: "no", evidence: [104, 113], kind: "semantics" },
  { id: "h14", split: "holdout", source: mitt, symbol: "emit", question: "Can a type-matched handler that throws prevent wildcard handlers from running in the same emit call?", statement: "a type-matched handler that throws can prevent wildcard handlers from running in the same emit call", truth: "yes", evidence: [109, 113], kind: "failure" },
  { id: "h15", split: "holdout", source: once, symbol: "once.f", question: "Does the wrapper returned by once call fn again on its second invocation?", statement: "the wrapper returned by once calls fn again on its second invocation", truth: "no", evidence: [23], kind: "mechanism" },
  { id: "h16", split: "holdout", source: once, symbol: "onceStrict.f", question: "Does the wrapper returned by onceStrict return the first result on a second call?", statement: "the wrapper returned by onceStrict returns the first result on a second call", truth: "no", evidence: [33, 34], kind: "failure", adversarial: "similar to once" },
  { id: "h17", split: "holdout", source: once, symbol: "once.f", question: "Does the wrapper returned by once store the first return value of fn?", statement: "the wrapper returned by once stores the first return value of fn", truth: "yes", evidence: [25], kind: "conditional-state" },
  { id: "h18", split: "holdout", source: debounce, symbol: "pDebounce", question: "Does pDebounce throw synchronously when wait is NaN?", statement: "pDebounce throws synchronously when wait is NaN", truth: "yes", evidence: [2, 3], kind: "failure" },
  { id: "h19", split: "holdout", source: debounce, symbol: "onAbort", question: "Does onAbort reject the handlers already captured by a running timeout callback?", statement: "onAbort rejects the handlers already captured by a running timeout callback", truth: "no", evidence: [45, 48, 22], kind: "cross-function" },
  { id: "h20", split: "holdout", source: retry, symbol: "validateRetries", question: "Does validateRetries throw when retries is Infinity?", statement: "validateRetries throws when retries is Infinity", truth: "no", evidence: [15], kind: "failure", probe: { op: "throws-any" } },
  { id: "h21", split: "holdout", source: retry, symbol: "validateOption", question: "Does validateOption throw when value is null?", statement: "validateOption throws when value is null", truth: "no", evidence: [39, 40], kind: "failure", probe: { op: "throws-any" } },
  { id: "h22", split: "holdout", source: memo, symbol: "getValidCacheItem", question: "Is the cache.delete call in getValidCacheItem guaranteed to remove an entry from a JavaScript Map?", statement: "the cache.delete call in getValidCacheItem is guaranteed to remove an entry from a JavaScript Map", truth: "insufficient", evidence: [], kind: "uncertainty" },
  { id: "h23", split: "holdout", source: once, symbol: "once", question: "Does wrappy(once) preserve properties that callers attach to the function it returns?", statement: "wrappy(once) preserves properties that callers attach to the function it returns", truth: "insufficient", evidence: [], kind: "uncertainty" },
  { id: "h24", split: "holdout", source: lru, symbol: "#moveToRecent", question: "Does #moveToRecent remove key from #oldCache?", statement: "#moveToRecent removes key from #oldCache", truth: "yes", evidence: [88], kind: "collection" },
  { id: "h25", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "saveUser", question: "Does saveUser write the user to the users map?", statement: "saveUser writes the user to the users map", truth: "no", evidence: [5, 6, 7], kind: "responsibility", adversarial: "comment claims a write" },
  { id: "h26", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "tokenFor", question: "Does a repeated tokenFor call with the same id return the stored token?", statement: "a repeated tokenFor call with the same id returns the stored token", truth: "no", evidence: [11, 13], kind: "mechanism", adversarial: "lookup and store keys differ" },
  { id: "h27", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "profile", question: "Does a repeated profile call with the same id return the stored value instead of rebuilding it?", statement: "a repeated profile call with the same id returns the stored value instead of rebuilding it", truth: "yes", evidence: [18, 19, 22, 24], kind: "mechanism", adversarial: "memoization split across helpers" },
  { id: "h28", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "resetBalance", question: "Can resetBalance change account.balance when allowed is falsy?", statement: "resetBalance can change account.balance when allowed is falsy", truth: "no", evidence: [30, 31], kind: "conditional-state", probe: { op: "guarded" } },
  { id: "h29", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "resetCopy", question: "Does resetCopy change the balance of the account object passed in?", statement: "resetCopy changes the balance of the account object passed in", truth: "no", evidence: [35, 36], kind: "identity", adversarial: "spread copy" },
  { id: "h30", split: "holdout", source: G("accounts", "server/accounts.ts"), symbol: "apply", question: "Does apply persist value to a database?", statement: "apply persists value to a database", truth: "insufficient", evidence: [], kind: "uncertainty" },
];
