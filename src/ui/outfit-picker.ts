// The outfit picker on the start screen and the "New" notice on the result.
//
// DOM only. What exists and how it is earned comes from src/wardrobe.ts; what
// this device owns and wears comes from src/wardrobe-store.ts, which is also
// where automation is kept in the starting outfit.
import { currentDailyStreak } from '../daily-streak.js';
import { getDailyChallenge } from '../daily-session.js';
import { getRunStamp } from '../run-context.js';
import {
  DAILY_DAYS_FOR_SCARF, WARDROBE, WARDROBE_SLOTS, isOwned, itemForKey, itemKey,
  type WardrobeItem, type WardrobeSlot,
} from '../wardrobe.js';
import { chooseItem, onWardrobeChange, readWardrobe, settleRun } from '../wardrobe-store.js';
import { announceGameStatus } from './accessibility.js';

const DAY_MS = 86_400_000;

function today(): number {
  return Math.floor(Date.now() / DAY_MS);
}

function earnable(): { slot: WardrobeSlot; item: WardrobeItem }[] {
  return WARDROBE_SLOTS.flatMap(slot => WARDROBE[slot].items
    .filter(item => item.earn !== null).map(item => ({ slot, item })));
}

/** How to earn a locked piece, with the progress this device can show. */
function earnCopy(slot: WardrobeSlot, item: WardrobeItem): string {
  if (slot === 'scarf' && item.id === 'striped') {
    const days = Math.min(currentDailyStreak(today()), DAILY_DAYS_FOR_SCARF);
    if (days > 0) return `${item.earn}. Day ${days} of ${DAILY_DAYS_FOR_SCARF}`;
  }
  return item.earn ?? '';
}

/** A small colour chip for a piece. Decorative: the name always sits beside it. */
function swatch(slot: WardrobeSlot, id: string): HTMLElement {
  const chip = document.createElement('span');
  chip.className = 'outfit-swatch';
  chip.dataset.piece = itemKey(slot, id);
  chip.setAttribute('aria-hidden', 'true');
  return chip;
}

/**
 * Build the picker inside `container`: one radio group per slot. Pieces this
 * device owns can be worn; the rest show how to earn them. Arrow keys move
 * within a group, and only an owned piece becomes the choice. `refresh` redraws
 * from storage; `dispose` stops the picker listening for wardrobe changes.
 */
export function buildOutfitPicker(
  container: HTMLElement, summary?: HTMLElement | null
): { refresh: () => void; dispose: () => void } {
  container.replaceChildren();
  const options: { slot: WardrobeSlot; item: WardrobeItem; button: HTMLButtonElement; earn: HTMLElement }[] = [];

  function refresh(): void {
    const state = readWardrobe();
    for (const { slot, item, button, earn } of options) {
      const owned = isOwned(state, slot, item.id);
      const worn = state.worn[slot] === item.id;
      const how = owned ? '' : earnCopy(slot, item);
      button.classList.toggle('selected', worn);
      button.classList.toggle('locked', !owned);
      button.setAttribute('aria-checked', String(worn));
      button.tabIndex = worn ? 0 : -1;
      if (owned) button.removeAttribute('aria-disabled');
      else button.setAttribute('aria-disabled', 'true');
      button.setAttribute('aria-label', owned ? item.name : `${item.name}. Locked. ${how}.`);
      earn.textContent = how;
      earn.hidden = owned;
    }
    if (summary) {
      const pieces = earnable();
      const count = pieces.filter(({ slot, item }) => isOwned(state, slot, item.id)).length;
      summary.textContent = `${count} of ${pieces.length} earned`;
    }
  }

  function choose(slot: WardrobeSlot, item: WardrobeItem, focus: boolean): void {
    const button = options.find(option => option.slot === slot && option.item === item)?.button;
    if (focus) button?.focus();
    if (!isOwned(readWardrobe(), slot, item.id)) {
      announceGameStatus(`${item.name} is locked. ${earnCopy(slot, item)}.`);
      return;
    }
    // The store reports a change back through onWardrobeChange. Redraw here as
    // well, so a pick that changes nothing still leaves the group consistent.
    if (chooseItem(slot, item.id)) announceGameStatus(`${item.name} on for the next run.`);
    refresh();
  }

  for (const slot of WARDROBE_SLOTS) {
    const group = document.createElement('div');
    group.className = 'outfit-slot';
    group.setAttribute('role', 'radiogroup');
    const label = document.createElement('span');
    label.className = 'outfit-slot-label';
    label.id = `outfitSlot-${slot}`;
    label.textContent = WARDROBE[slot].label;
    group.setAttribute('aria-labelledby', label.id);
    group.appendChild(label);
    const items: readonly WardrobeItem[] = WARDROBE[slot].items;
    items.forEach((item, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'outfit-option';
      button.setAttribute('role', 'radio');
      button.dataset.slot = slot;
      button.dataset.item = item.id;
      const name = document.createElement('span');
      name.className = 'outfit-name';
      name.textContent = item.name;
      const earn = document.createElement('span');
      earn.className = 'outfit-earn';
      const text = document.createElement('span');
      text.className = 'outfit-text';
      text.append(name, earn);
      button.append(swatch(slot, item.id), text);
      button.addEventListener('click', () => choose(slot, item, false));
      button.addEventListener('keydown', (event) => {
        const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1
          : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        choose(slot, items[(index + step + items.length) % items.length]!, true);
      });
      options.push({ slot, item, button, earn });
      group.appendChild(button);
    });
    container.appendChild(group);
  }

  refresh();
  return { refresh, dispose: onWardrobeChange(refresh) };
}

/** The fact the result screen hands over about the run that just ended. */
export interface EndedRun {
  finished: boolean;
  /** The finish time is one the level accepts. */
  validFinish: boolean;
  tier: string;
}

/**
 * Settle what the ended run earned and, when a piece is new to this device,
 * return a short notice for the result screen with a button to wear it.
 * Returns null when nothing is new, and never throws: an outfit must not be
 * able to block a result.
 *
 * Which runs count: the regular mountain, today's or yesterday's Daily
 * Mountain and a friend's link all do. A ?seed= practice world does not,
 * because its obstacles can be chosen; an older Daily Mountain date is the
 * same choice across hundreds of fixed worlds, so it does not either.
 * Yesterday's is allowed for a run that crosses midnight UTC. Automation never
 * counts (src/wardrobe-store.ts).
 */
export function buildOutfitNotice(run: EndedRun): HTMLElement | null {
  try {
    const daily = getDailyChallenge();
    const earned = settleRun({
      counts: !getRunStamp().practice || (daily !== null && daily.day >= today() - 1),
      finished: run.finished && run.validFinish,
      difficulty: run.tier,
      dailyStreakDays: currentDailyStreak(today()),
    }).map(itemForKey).filter(found => found !== null);
    if (!earned.length) return null;
    return noticeFor(earned);
  } catch (error) {
    console.warn('Outfit notice unavailable', error);
    return null;
  }
}

function noticeFor(earned: { slot: WardrobeSlot; item: WardrobeItem }[]): HTMLElement {
  const names = earned.map(({ item }) => item.name).join(', ');
  const them = earned.length > 1 ? 'them' : 'it';
  const notice = document.createElement('section');
  notice.id = 'outfitNotice';
  notice.setAttribute('aria-label', 'New outfit piece');
  const first = earned[0]!;
  const copy = document.createElement('p');
  copy.id = 'outfitNoticeText';
  const lead = document.createElement('strong');
  lead.textContent = 'New: ';
  copy.append(lead, names);
  const wear = document.createElement('button');
  wear.type = 'button';
  wear.id = 'wearOutfitPiece';
  wear.setAttribute('aria-describedby', copy.id);
  // What he wore in those slots before, so a second press puts it back.
  const before = readWardrobe().worn;
  function show(): void {
    const worn = readWardrobe().worn;
    const on = earned.every(({ slot, item }) => worn[slot] === item.id);
    wear.setAttribute('aria-pressed', String(on));
    wear.textContent = on ? `Wearing ${them}` : `Wear ${them}`;
  }
  wear.addEventListener('click', () => {
    const on = wear.getAttribute('aria-pressed') === 'true';
    for (const { slot, item } of earned) chooseItem(slot, on ? before[slot] : item.id);
    show();
    announceGameStatus(on ? `${names} off.` : `${names} on for the next run.`);
  });
  show();
  notice.append(swatch(first.slot, first.item.id), copy, wear);
  // The result announces itself as it opens. Add the piece to that same message
  // once it is set, so a screen reader hears it without hunting for the notice.
  setTimeout(() => {
    const said = document.getElementById('gameAnnouncements')?.textContent ?? '';
    if (notice.isConnected) announceGameStatus(`${said} New outfit piece: ${names}.`.trim());
  }, 0);
  return notice;
}
