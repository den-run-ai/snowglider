// Keep the same modal focus boundary from impact through retry. Closing it
// (restart, scene replacement, teardown) cancels both ways to reveal the recap.
export function showCrashPreview(overlay: HTMLElement, restart: HTMLElement, preview: Promise<void>, onReveal?: () => void) {
  const skip = document.createElement('button');
  skip.type = 'button';
  skip.id = 'skipCrash';
  skip.textContent = 'Skip';
  skip.setAttribute('aria-label', 'Skip crash animation');
  overlay.classList.add('showing-impact');
  overlay.appendChild(skip);
  let active = true;
  // A stalled RAF or a broken renderer must never leave the player stranded.
  const fallback = window.setTimeout(reveal, 2000);

  function dispose() {
    active = false;
    window.clearTimeout(fallback);
    document.removeEventListener('visibilitychange', onVisibility);
    overlay.classList.remove('showing-impact');
    skip.remove();
  }

  function reveal() {
    if (!active) return;
    dispose();
    onReveal?.();
    restart.focus({ preventScroll: true });
  }

  function onVisibility() {
    if (document.hidden) reveal();
  }

  // Native activation keeps a held steering touch from also skipping the crash.
  skip.addEventListener('click', reveal);
  skip.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault();
      reveal();
    }
  });
  document.addEventListener('visibilitychange', onVisibility);
  void preview.then(reveal, reveal);
  return { skip, dispose };
}
