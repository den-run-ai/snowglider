// Keyboard prompt for a first desktop run.
//
// A keyboard run starts with no control on screen: the key list sits in a folded
// panel. Phones already show labelled steer, speed and brake buttons during the
// run. Show the keys at the first playable frame and keep them until the player
// steers once. The device then remembers, so a returning player never sees them.
//
// Render-only DOM. It reads nothing from the simulation and writes nothing to it.
// Off under automation, like the intro and sound effects, so captured HUD layouts
// stay as they were. A test opts in with window.testHooks.steerPromptEnabled.
import { isAutomatedClient } from '../analytics-env.js';
import { Controls } from '../controls.js';
import { setPanelCollapsed } from './collapsible-panel.js';

const LEARNED_KEY = 'snowgliderSteerLearned';
// Page memory. It is also the only record when browser storage is blocked.
let steeredThisPage = false;

function element(id: string): HTMLElement | null {
  return typeof document === 'undefined' ? null : document.getElementById(id);
}

function hasLearned(): boolean {
  if (steeredThisPage) return true;
  try { return window.localStorage.getItem(LEARNED_KEY) === '1'; }
  catch { return false; }
}

function wanted(): boolean {
  try {
    if (isAutomatedClient() && window.testHooks?.steerPromptEnabled !== true) return false;
    return !Controls.isTouchDevice() && !hasLearned();
  } catch { return false; }
}

/** Show the keys for this run unless this device has already steered.
 * Returns whether the prompt is up, so the loop knows to watch for steering. */
export function showSteerPrompt(canJump: boolean): boolean {
  const prompt = element('steerPrompt');
  if (!prompt) return false;
  const show = wanted();
  // A freshly expanded camera tray obscures the keys for the first four
  // seconds on smaller laptops. Fold once at handoff, preserving pin settings
  // and letting players reopen any panel immediately.
  if (show) {
    for (const id of ['controlsInfo', 'cameraControls', 'gameStatsContainer']) {
      const panel = element(id);
      const toggle = panel?.querySelector<HTMLElement>('.panel-disclosure');
      if (panel && toggle) setPanelCollapsed(panel, toggle, true);
    }
  }
  const jump = element('steerPromptJump');
  if (jump) jump.hidden = !canJump;
  prompt.hidden = !show;
  return show;
}

/** Put the prompt away for this run. A later run shows it again until the player steers. */
export function hideSteerPrompt(): void {
  const prompt = element('steerPrompt');
  if (prompt) prompt.hidden = true;
}

/** The player steered while the prompt was up. Put it away on this device for good. */
export function steerPromptSteered(): void {
  hideSteerPrompt();
  steeredThisPage = true;
  try { window.localStorage.setItem(LEARNED_KEY, '1'); }
  catch { /* Page memory still holds for this visit. */ }
}
