// A finish shows the arrival before its recap: the scene stays clear while he
// stops and celebrates, the time lands on the arch, then a compact recap
// comes in. Closing the dialog (restart, scene replacement, teardown) cancels
// every way to reveal the recap, as the crash preview does.

/** What the game hands over for one arrival. Every part is optional. */
export interface ArrivalEffect {
  /** Resolves when the recap should come in. Absent: show it at once. */
  preview?: Promise<void>;
  /** Resolves when the finish time lands. Absent: no readout. */
  landed?: Promise<void>;
  /** Where the time belongs, as a fraction of the canvas, or null out of view. */
  anchor?(): { x: number; y: number } | null;
  /** Stop the animation. Called once, when the dialog closes. */
  dispose?(): void;
}

/** Ignore stray steering input for this long after the line. */
const SKIP_GUARD_MS = 500;
/** A stalled frame loop or a broken renderer must never strand the player. */
const FALLBACK_MS = 5000;

/**
 * Show the arrival over the result dialog and switch the recap to its compact
 * layout. Any key, tap or click skips to the recap. During the first half
 * second only Escape and a click or tap on the Skip button do, so a steering
 * or jump key still held from the run does not throw the arrival away.
 */
export function showArrivalPreview(overlay: HTMLElement, restart: HTMLElement, effect: ArrivalEffect,
  result: { time: string; best: boolean }, onReveal?: () => void): { skip: HTMLButtonElement; dispose(): void } {
  const content = overlay.querySelector<HTMLElement>('#gameOverContent');
  const actions = overlay.querySelector<HTMLElement>('#gameOverActions');
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.id = 'skipArrival';
  skip.textContent = 'Skip';
  skip.setAttribute('aria-label', 'Skip to the result');

  // The dialog already announces the result. This is the picture of it.
  const readout = document.createElement('div');
  readout.id = 'arrivalTime';
  readout.setAttribute('aria-hidden', 'true');
  readout.hidden = true;
  if (result.best) {
    const best = document.createElement('span');
    best.textContent = 'New best';
    readout.appendChild(best);
    readout.classList.add('best');
  }
  const time = document.createElement('strong');
  time.textContent = result.time;
  readout.appendChild(time);

  // Splits, sharing, the Daily Mountain card, sign-in and the board stay one
  // step away, as crash options do.
  const more = document.createElement('button');
  more.type = 'button';
  more.id = 'moreRunOptions';
  more.textContent = 'Splits & more';
  if (content) more.setAttribute('aria-controls', content.id);
  more.setAttribute('aria-expanded', 'false');

  function setOptions(open: boolean): void {
    overlay.classList.toggle('options-open', open);
    more.setAttribute('aria-expanded', String(open));
    more.textContent = open ? 'Back to result' : 'Splits & more';
    if (content) content.scrollTop = 0;
  }
  function onMore(): void {
    setOptions(!overlay.classList.contains('options-open'));
  }
  // Sign-in lives with the folded options. Unfold them before the save
  // button's own handler looks for the account controls.
  function onSave(event: Event): void {
    const target = event.target as Partial<Element> | null;
    const save = typeof target?.closest === 'function' ? target.closest('#saveScoreButton') : null;
    if (save && !overlay.classList.contains('options-open')) setOptions(true);
  }

  function place(): void {
    if (readout.hidden) return;
    const canvas = document.getElementById('gameCanvas');
    const frame = (canvas ?? overlay).getBoundingClientRect();
    const box = overlay.getBoundingClientRect();
    const anchor = effect.anchor?.() ?? null;
    if (!anchor) {
      readout.style.left = readout.style.top = '';
      return;
    }
    // Hang on the banner over his head, and stay on screen at any size or crop.
    const half = readout.offsetWidth / 2 + 8, tall = readout.offsetHeight / 2 + 8;
    const x = frame.left - box.left + anchor.x * frame.width;
    const y = frame.top - box.top + anchor.y * frame.height;
    readout.style.left = `${Math.max(half, Math.min(box.width - half, x))}px`;
    readout.style.top = `${Math.max(tall, Math.min(box.height - tall, y))}px`;
  }
  let placing = 0;
  function onResize(): void {
    // Let the scene repaint at the new size before reading the arch again.
    if (typeof requestAnimationFrame !== 'function') { place(); return; }
    if (placing) cancelAnimationFrame(placing);
    placing = requestAnimationFrame(place);
  }

  overlay.classList.add('arrival-result');
  actions?.appendChild(more);
  more.addEventListener('click', onMore);
  overlay.addEventListener('click', onSave, true);
  overlay.insertBefore(readout, overlay.firstChild);
  window.addEventListener('resize', onResize);

  let previewing = false;
  let disposed = false;
  let fallback = 0;
  // A stray Space went down on Skip: its release must not click the button.
  let strayRelease = false;
  const shownAt = performance.now();

  function endPreview(): void {
    if (!previewing) return;
    previewing = false;
    window.clearTimeout(fallback);
    document.removeEventListener('visibilitychange', onVisibility);
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('keyup', onKeyUp, true);
    overlay.removeEventListener('click', onTap);
    overlay.classList.remove('showing-arrival');
    skip.remove();
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    endPreview();
    if (placing) cancelAnimationFrame(placing);
    window.removeEventListener('resize', onResize);
    more.removeEventListener('click', onMore);
    overlay.removeEventListener('click', onSave, true);
    overlay.classList.remove('arrival-result');
    more.remove();
    readout.remove();
    effect.dispose?.();
  }

  function reveal(): void {
    if (!previewing || disposed) return;
    endPreview();
    onReveal?.();
    restart.focus({ preventScroll: true });
  }

  function guarded(): boolean {
    return performance.now() - shownAt < SKIP_GUARD_MS;
  }
  function onVisibility(): void {
    if (document.hidden) reveal();
  }
  function onKey(event: KeyboardEvent): void {
    // A held steering key repeats; Tab and modifiers are not a request to skip.
    // Browser shortcuts (reload, dev tools) keep their own meaning.
    if (event.repeat || event.key === 'Tab' || event.key === 'Shift' || event.key === 'Control'
      || event.key === 'Alt' || event.key === 'Meta') return;
    if (event.ctrlKey || event.metaKey || event.altKey || /^F\d+$/.test(event.key)) return;
    if (guarded() && event.key !== 'Escape') {
      // Skip holds the focus, so a jump key pressed as he crosses the line is
      // aimed at it. That press is a stray, not a choice: keep it from
      // activating the button, now or when the key comes back up.
      if (event.target === skip && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        strayRelease = event.key === ' ';
      }
      return;
    }
    // Do not let the same press reach the Restart button that takes focus.
    event.preventDefault();
    event.stopPropagation();
    reveal();
  }
  function onKeyUp(event: KeyboardEvent): void {
    if (!strayRelease || event.key !== ' ') return;
    strayRelease = false;
    event.preventDefault();
  }
  function onTap(event: Event): void {
    if (guarded() && event.target !== skip) return;
    reveal();
  }

  if (effect.landed) {
    void effect.landed.then(() => {
      if (disposed) return;
      readout.hidden = false;
      place();
    }, () => undefined);
  }
  if (effect.preview) {
    previewing = true;
    overlay.classList.add('showing-arrival');
    overlay.appendChild(skip);
    fallback = window.setTimeout(reveal, FALLBACK_MS);
    // Native activation keeps a held steering touch from also skipping.
    overlay.addEventListener('click', onTap);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('visibilitychange', onVisibility);
    void effect.preview.then(reveal, reveal);
  } else {
    onReveal?.();
  }
  return { skip, dispose };
}
