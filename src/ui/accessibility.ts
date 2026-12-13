// DOM-only accessibility helpers. No game state, timers, or per-frame observers.
const sessions = new Map<HTMLElement, {
  close: (restore: boolean) => void;
  refresh: () => void;
  onResume: (() => void) | undefined;
}>();
const stack: HTMLElement[] = [];

export function announceGameStatus(message: string): void {
  if (typeof document === 'undefined') return;
  const region = document.getElementById('gameAnnouncements');
  if (region) region.textContent = message;
}

export function closeOverlayFocus(root: HTMLElement, restore = true): void {
  sessions.get(root)?.close(restore);
}

/** A child dialog must restore its inert snapshot before the parent can close. */
export function isOverlayCovered(root: HTMLElement): boolean {
  return sessions.has(root) && stack.at(-1) !== root;
}

/** Trap focus inside a blocking surface, including explicitly allowed account UI.
 * Snapshots preserve nested dialog/disclosure inert state; closing restores it.
 * Only direct body additions are observed, so HUD/frame updates incur no work. */
export function openOverlayFocus(root: HTMLElement, options: {
  initialFocus?: HTMLElement | null;
  allowed?: HTMLElement[];
  onEscape?: () => void;
  onClose?: () => void;
  onResume?: () => void;
  modal?: boolean;
} = {}): void {
  closeOverlayFocus(root, false);
  const doc = root.ownerDocument;
  const previous = doc.activeElement as HTMLElement | null;
  const allowed = [root, ...(options.allowed ?? [])];
  // Explicit debug controls must remain reachable on the menu/result too, so a
  // phone tester can stop/download after a run. Resolve lazily: diagnostics may
  // mount after this dialog. Normal player pages have no such element.
  const scopes = (): HTMLElement[] => {
    const diagnostics = doc.getElementById('diagOverlay');
    return diagnostics ? [...allowed, diagnostics] : allowed;
  };
  const allowedInert = allowed.map((scope) => scope.inert);
  for (const scope of allowed) scope.inert = false;
  const changed = new Map<HTMLElement, boolean>();
  if (options.modal !== false) root.setAttribute('aria-modal', 'true');
  root.tabIndex = -1;
  stack.push(root);

  function isolate(parent: Element): void {
    const currentScopes = scopes();
    for (const node of Array.from(parent.children)) {
      const el = node as HTMLElement;
      if (currentScopes.includes(el) || el.id === 'gameAnnouncements' || el.tagName === 'SCRIPT') continue;
      if (currentScopes.some((scope) => el.contains(scope))) isolate(el);
      else {
        if (!changed.has(el)) changed.set(el, el.inert);
        el.inert = true;
      }
    }
  }
  isolate(doc.body);
  const Observer = doc.defaultView?.MutationObserver;
  const observer = Observer ? new Observer(() => {
    if (stack.at(-1) !== root) return;
    if (!root.isConnected) closeOverlayFocus(root, false);
    else isolate(doc.body);
  }) : null;
  observer?.observe(doc.body, { childList: true });

  const selector = 'button, a[href], summary, input, select, textarea, [tabindex]';
  function focusable(): HTMLElement[] {
    return scopes().flatMap((scope) => Array.from(scope.querySelectorAll<HTMLElement>(selector)))
      .filter((el) => el.tabIndex >= 0 && !el.matches(':disabled') && !el.closest('[inert]')
        && el.getClientRects().length > 0);
  }
  function focusFirst(): void {
    (options.initialFocus ?? focusable()[0] ?? root).focus({ preventScroll: true });
  }
  function onKey(event: KeyboardEvent): void {
    if (stack.at(-1) !== root) return;
    // A nondismissable result/recovery surface must let nested disclosures own
    // Escape (for example Guest sign-in options inside the result dialog).
    if (event.key === 'Escape' && options.onEscape) {
      event.preventDefault();
      event.stopPropagation();
      options.onEscape?.();
    } else if (event.key === 'Tab') {
      const candidates = focusable();
      const first = candidates[0];
      const last = candidates.at(-1);
      if (!first || (event.shiftKey && (doc.activeElement === first || doc.activeElement === root))) {
        event.preventDefault();
        (last ?? root).focus();
      } else if (!event.shiftKey && (doc.activeElement === last || doc.activeElement === root)) {
        event.preventDefault();
        first.focus();
      }
    }
  }
  function onFocus(event: FocusEvent): void {
    if (stack.at(-1) !== root) return;
    if (!scopes().some((scope) => scope.contains(event.target as Node))) focusFirst();
  }
  doc.addEventListener('keydown', onKey, true);
  doc.addEventListener('focusin', onFocus);
  sessions.set(root, { refresh: () => isolate(doc.body), onResume: options.onResume, close(restore) {
    observer?.disconnect();
    doc.removeEventListener('keydown', onKey, true);
    doc.removeEventListener('focusin', onFocus);
    options.onClose?.();
    for (const [el, wasInert] of changed) el.inert = wasInert;
    allowed.forEach((scope, index) => { scope.inert = allowedInert[index] ?? false; });
    const wasActive = stack.at(-1) === root;
    stack.splice(stack.indexOf(root), 1);
    sessions.delete(root);
    const active = stack.at(-1);
    if (active) sessions.get(active)?.refresh();
    if (restore && previous?.isConnected && !previous.closest('[inert]')) previous.focus({ preventScroll: true });
    if (wasActive && active && stack.at(-1) === active) sessions.get(active)?.onResume?.();
  } });
  focusFirst();
}

export function focusGameCanvas(): void {
  const canvas = document.getElementById('gameCanvas');
  if (!canvas) return;
  canvas.tabIndex = -1;
  canvas.setAttribute('aria-label', 'Ski slope. Arrow keys or WASD to ski. V changes camera. Open Game Controls for more options.');
  canvas.focus({ preventScroll: true });
}
