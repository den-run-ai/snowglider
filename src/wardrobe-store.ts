// What this device has earned and what he wears, plus the tally of the run in
// progress. Device only: one localStorage key, no account, no network.
//
// Cosmetic bookkeeping. The loop reports two events it already has (a graded
// landing and the avalanche's release); nothing here reads position or velocity
// or writes anything the simulation reads.
//
// Off under automation, like the intro, crash debris and sound effects: nothing
// is earned, stored or worn, so captured scenes and seeded runs keep the outfit
// he starts with. A test opts in with window.testHooks.wardrobeEnabled.
import { isAutomatedClient } from './analytics-env.js';
import { safeGetItem, safeSetItem } from './offline/offline-store.js';
import {
  DEFAULT_OUTFIT, earnedByRun, emptyWardrobe, grantItems, mergeOwned, newRunTally, parseWardrobe,
  serializeWardrobe, tallyLanding, unknownOwned, wearItem,
  type ItemKey, type Outfit, type RunFacts, type WardrobeSlot, type WardrobeState,
} from './wardrobe.js';

export const WARDROBE_KEY = 'snowgliderWardrobe';

// Page memory. It is also the only record when browser storage is blocked.
let page: WardrobeState = emptyWardrobe();
// The last write did not reach storage, so the page holds the newer choice.
let unsaved = false;
let tally = newRunTally();
// Pieces first earned in the run in progress. A result shown twice reports the same.
let earnedThisRun: ItemKey[] = [];
// The facts the run in progress was last settled with, once its result is up.
let settled: Omit<RunFacts, 'tally'> | null = null;
const listeners = new Set<() => void>();

/** Whether pieces may be earned, stored and worn in this page. */
export function wardrobeEnabled(): boolean {
  try {
    return !(isAutomatedClient() && window.testHooks?.wardrobeEnabled !== true);
  } catch {
    return false;
  }
}

function write(): void {
  // Pieces a newer build stored and this one does not have go back untouched.
  const keep = unknownOwned(safeGetItem(WARDROBE_KEY));
  unsaved = !safeSetItem(WARDROBE_KEY, serializeWardrobe(page, keep));
}

function sync(): WardrobeState {
  const raw = safeGetItem(WARDROBE_KEY);
  if (raw !== null) {
    // Another tab may have earned or chosen something since this page last read.
    const stored = parseWardrobe(raw);
    page = unsaved ? mergeOwned(page, stored) : mergeOwned(stored, page);
  }
  // A write that failed is tried again on each read, so a piece earned while
  // storage was full is kept once there is room.
  if (unsaved) write();
  return page;
}

function save(next: WardrobeState): void {
  page = next;
  write();
  for (const listener of [...listeners]) {
    try { listener(); } catch (error) { console.warn('Outfit listener failed', error); }
  }
}

/** What this device owns and wears. Nothing owned under automation. */
export function readWardrobe(): WardrobeState {
  return wardrobeEnabled() ? sync() : emptyWardrobe();
}

/** The outfit for the next run. Always the starting outfit under automation. */
export function wornOutfit(): Outfit {
  return { ...(wardrobeEnabled() ? sync().worn : DEFAULT_OUTFIT) };
}

/** Wear an owned piece from the next run on. Returns whether the outfit changed. */
export function chooseItem(slot: WardrobeSlot, id: string): boolean {
  if (!wardrobeEnabled()) return false;
  const before = sync();
  const next = wearItem(before, slot, id);
  if (next === before) return false;
  save(next);
  return true;
}

/** Call when the picker or the result notice should redraw. Returns the unsubscribe. */
export function onWardrobeChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** A new run starts with nothing counted. */
export function beginRunTally(): void {
  tally = newRunTally();
  earnedThisRun = [];
  settled = null;
}

/** A landing the game graded: 'clean', 'ok', 'sketchy' or 'wipeout'. */
export function noteGradedLanding(quality: string): void {
  tallyLanding(tally, quality);
  // The step that ends a run shows its result before the loop reports that
  // step's landing. Settle again so a third clean landing that ends in a crash
  // is still stored; the result already on screen does not announce it.
  if (settled) settleRun(settled);
}

/** The avalanche was released during this run. */
export function noteAvalancheReleased(): void {
  tally.avalancheReleased = true;
}

/**
 * The run has ended: store whatever it earned and return the pieces that are
 * new to this device. Calling again for the same run returns the same pieces.
 */
export function settleRun(run: Omit<RunFacts, 'tally'>): ItemKey[] {
  if (!wardrobeEnabled()) return [];
  settled = { ...run };
  const granted = grantItems(sync(), earnedByRun({ ...run, tally }));
  if (granted.added.length) {
    earnedThisRun = [...earnedThisRun, ...granted.added];
    save(granted.state);
  }
  return [...earnedThisRun];
}
