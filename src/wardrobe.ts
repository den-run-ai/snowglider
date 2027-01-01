// The snowman's wardrobe: which pieces exist, how each is earned and what a
// device may keep. Nothing here imports, reads a clock, touches the DOM or draws
// a random number. Every rule is a pure function of what the caller hands in, so
// the rules run headlessly and cannot reach physics, scoring or seeded streams.
//
// Add a piece by adding one catalog row and one rule in earnedByRun. Add a slot
// by adding it to WARDROBE_SLOTS, Outfit and the catalog.

export const WARDROBE_SLOTS = ['hat', 'band', 'eyewear', 'scarf'] as const;
export type WardrobeSlot = (typeof WARDROBE_SLOTS)[number];

/** One choice per slot. The first catalog row of each slot is what he starts with. */
export interface Outfit {
  hat: 'classic' | 'bobble';
  band: 'classic' | 'gold';
  eyewear: 'none' | 'goggles';
  // Keep the original 'striped' ID so saved unlocks and selections still work.
  scarf: 'classic' | 'striped';
}

export interface WardrobeItem<S extends WardrobeSlot = WardrobeSlot> {
  readonly id: Outfit[S];
  readonly name: string;
  /** What the player does to earn it. Null for the piece he starts with. */
  readonly earn: string | null;
}

type Catalog = { readonly [S in WardrobeSlot]: { readonly label: string; readonly items: readonly WardrobeItem<S>[] } };

/** Clean landings in a row, in one Expert run, that earn the goggles. */
export const CLEAN_LANDINGS_FOR_GOGGLES = 3;
/** Days in a row on the Daily Mountain that earn the alpine blue scarf. */
export const DAILY_DAYS_FOR_SCARF = 7;

export const WARDROBE: Catalog = {
  hat: {
    label: 'Hat',
    items: [
      { id: 'classic', name: 'Top hat', earn: null },
      { id: 'bobble', name: 'Bobble hat', earn: 'Finish a Bunny run' },
    ],
  },
  band: {
    label: 'Hat band',
    items: [
      { id: 'classic', name: 'Red and gold band', earn: null },
      { id: 'gold', name: 'Gold band', earn: 'Outrun the avalanche to the finish' },
    ],
  },
  eyewear: {
    label: 'Eyewear',
    items: [
      { id: 'none', name: 'None', earn: null },
      { id: 'goggles', name: 'Goggles', earn: 'Land three clean jumps in a row on Expert' },
    ],
  },
  scarf: {
    label: 'Scarf',
    items: [
      { id: 'classic', name: 'Red scarf', earn: null },
      { id: 'striped', name: 'Alpine blue scarf', earn: 'Finish the Daily Mountain seven days in a row' },
    ],
  },
};

/** An earnable piece, written as slot and id, such as "hat:bobble". */
export type ItemKey = `${WardrobeSlot}:${string}`;

export interface WardrobeState {
  /** Earned pieces only. The starting pieces are always owned and never listed. */
  readonly owned: readonly ItemKey[];
  readonly worn: Outfit;
}

export const DEFAULT_OUTFIT: Readonly<Outfit> = Object.freeze({
  hat: 'classic', band: 'classic', eyewear: 'none', scarf: 'classic',
});

function isSlot(value: unknown): value is WardrobeSlot {
  return typeof value === 'string' && (WARDROBE_SLOTS as readonly string[]).includes(value);
}

/** The catalog row for a slot and id, or null when no such piece exists. */
export function findItem(slot: WardrobeSlot, id: unknown): WardrobeItem | null {
  if (typeof id !== 'string') return null;
  const items: readonly WardrobeItem[] = WARDROBE[slot].items;
  return items.find(item => item.id === id) ?? null;
}

/** Split "hat:bobble" into its catalog row. Null for anything not in the catalog. */
export function itemForKey(key: unknown): { slot: WardrobeSlot; item: WardrobeItem } | null {
  if (typeof key !== 'string') return null;
  const at = key.indexOf(':');
  const slot = key.slice(0, at);
  if (at < 1 || !isSlot(slot)) return null;
  const item = findItem(slot, key.slice(at + 1));
  return item ? { slot, item } : null;
}

export function itemKey(slot: WardrobeSlot, id: string): ItemKey {
  return `${slot}:${id}`;
}

/** A device with nothing earned, wearing what he starts with. */
export function emptyWardrobe(): WardrobeState {
  return { owned: [], worn: { ...DEFAULT_OUTFIT } };
}

/** Whether this device may wear the piece: he starts with it, or it was earned. */
export function isOwned(state: WardrobeState, slot: WardrobeSlot, id: unknown): boolean {
  const item = findItem(slot, id);
  return !!item && (item.earn === null || state.owned.includes(itemKey(slot, item.id)));
}

function earnableKeys(list: unknown): ItemKey[] {
  if (!Array.isArray(list)) return [];
  const owned: ItemKey[] = [];
  for (const key of list) {
    const found = itemForKey(key);
    if (!found || found.item.earn === null) continue;
    const clean = itemKey(found.slot, found.item.id);
    if (!owned.includes(clean)) owned.push(clean);
  }
  return owned;
}

/**
 * Read what a device stored. Anything unreadable, unknown or not owned falls
 * back to the starting piece for that slot, so stored text can never put him
 * in a piece this device has not earned or the game does not have.
 */
export function parseWardrobe(raw: string | null | undefined): WardrobeState {
  if (typeof raw !== 'string') return emptyWardrobe();
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return emptyWardrobe(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptyWardrobe();
  const stored = value as { owned?: unknown; worn?: unknown };
  const state: WardrobeState = { owned: earnableKeys(stored.owned), worn: { ...DEFAULT_OUTFIT } };
  const worn = stored.worn && typeof stored.worn === 'object' && !Array.isArray(stored.worn)
    ? stored.worn as Record<string, unknown> : {};
  let next = state;
  for (const slot of WARDROBE_SLOTS) next = wearItem(next, slot, worn[slot]);
  return next;
}

const UNKNOWN_KEY = /^[a-z]{1,16}:[a-z0-9-]{1,24}$/;
const UNKNOWN_KEPT = 32;

/**
 * Pieces a stored record lists that this build does not have. A newer build on
 * the same device may have earned them, so a write from this one hands them
 * back untouched (serializeWardrobe) and an older tab cannot erase them. They
 * are never owned or worn here. Bounded, so stored text cannot grow the record.
 */
export function unknownOwned(raw: string | null | undefined): string[] {
  if (typeof raw !== 'string') return [];
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return []; }
  const list = value && typeof value === 'object' ? (value as { owned?: unknown }).owned : null;
  if (!Array.isArray(list)) return [];
  const kept: string[] = [];
  for (const key of list) {
    if (kept.length >= UNKNOWN_KEPT) break;
    if (typeof key !== 'string' || !UNKNOWN_KEY.test(key) || itemForKey(key) || kept.includes(key)) continue;
    kept.push(key);
  }
  return kept;
}

/**
 * The text a device stores. parseWardrobe reads it back unchanged. `keep` is
 * what unknownOwned found in the record being replaced.
 */
export function serializeWardrobe(state: WardrobeState, keep: readonly string[] = []): string {
  return JSON.stringify({ v: 1, owned: [...state.owned, ...keep], worn: { ...state.worn } });
}

/** Put a piece on. A piece that is unknown or not owned changes nothing. */
export function wearItem(state: WardrobeState, slot: WardrobeSlot, id: unknown): WardrobeState {
  const item = findItem(slot, id);
  if (!item || !isOwned(state, slot, item.id) || state.worn[slot] === item.id) return state;
  return { owned: state.owned, worn: { ...state.worn, [slot]: item.id } };
}

/** Add earned pieces. `added` lists only those this device did not already own. */
export function grantItems(state: WardrobeState, keys: readonly unknown[]): { state: WardrobeState; added: ItemKey[] } {
  const added = earnableKeys(keys).filter(key => !state.owned.includes(key));
  if (!added.length) return { state, added };
  return { state: { owned: [...state.owned, ...added], worn: state.worn }, added };
}

/** Keep everything either side has earned. Used to fold in another tab's pieces. */
export function mergeOwned(state: WardrobeState, other: WardrobeState): WardrobeState {
  return grantItems(state, other.owned).state;
}

/** What one run has done so far. Built only from the physics result's own events. */
export interface RunTally {
  /** The avalanche was released at some point in this run. */
  avalancheReleased: boolean;
  /** Clean graded landings since the last graded landing that was not clean. */
  cleanStreak: number;
  bestCleanStreak: number;
}

export function newRunTally(): RunTally {
  return { avalancheReleased: false, cleanStreak: 0, bestCleanStreak: 0 };
}

/**
 * Count one graded landing. Only a clean one extends the row; any other grade
 * ends it. Landings the game does not grade never reach this function, so they
 * neither count nor break the row.
 */
export function tallyLanding(tally: RunTally, quality: unknown): void {
  if (quality === 'clean') {
    tally.cleanStreak += 1;
    if (tally.cleanStreak > tally.bestCleanStreak) tally.bestCleanStreak = tally.cleanStreak;
  } else if (typeof quality === 'string') {
    tally.cleanStreak = 0;
  }
}

/** The facts about one ended run that the rules read. */
export interface RunFacts {
  /** False for a practice seed and for automation. Such a run earns nothing. */
  counts: boolean;
  /** He reached the finish in a time the level accepts. */
  finished: boolean;
  /** The level the run was played on. */
  difficulty: string;
  tally: Readonly<RunTally>;
  /** Days in a row on the Daily Mountain, counting a finish that just ended. */
  dailyStreakDays: number;
}

/**
 * Every piece this run meets the rule for, owned already or not.
 *  - Bobble hat: a Bunny finish.
 *  - Gold band: a finish in a run whose avalanche was released.
 *  - Goggles: three clean landings in a row in one Expert run, finished or not.
 *  - Alpine blue scarf: a finish while the Daily Mountain streak stands at seven days.
 */
export function earnedByRun(run: RunFacts): ItemKey[] {
  if (!run.counts) return [];
  const earned: ItemKey[] = [];
  if (run.finished && run.difficulty === 'bunny') earned.push('hat:bobble');
  if (run.finished && run.tally.avalancheReleased) earned.push('band:gold');
  if (run.difficulty === 'expert' && run.tally.bestCleanStreak >= CLEAN_LANDINGS_FOR_GOGGLES) {
    earned.push('eyewear:goggles');
  }
  if (run.finished && Number.isFinite(run.dailyStreakDays) && run.dailyStreakDays >= DAILY_DAYS_FOR_SCARF) {
    earned.push('scarf:striped');
  }
  return earned;
}
