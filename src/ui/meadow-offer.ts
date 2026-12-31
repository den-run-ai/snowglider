// The Practice meadow's way in, on the result sheet after a crash.
//
// The meadow (src/practice-meadow.ts) is an untimed open slope with no rocks or
// trees. It is not a start-screen choice: the start screen keeps one way to
// begin a run. A run that ended in a crash offers the meadow instead, at the
// moment a player wants somewhere to practice turns. While the level has no
// finish on this device the offer sits under the coaching tip; once it has, the
// offer moves under "Share & more" with the other run options.

export type MeadowOfferPlace = 'tip' | 'more';

export interface MeadowOfferRun {
  /** The run crossed the finish line. */
  finished: boolean;
  /** The run was a Daily Mountain. */
  daily: boolean;
  /** The run's world was a practice world (`?seed=`, a Daily or a long run). */
  practice: boolean;
  /** The level already has a finish on this device. */
  hasFinish: boolean;
  /** An in-page `?test=` suite is running. */
  testMode: boolean;
}

/**
 * Where the result sheet offers the meadow after `run`, if anywhere. Only a
 * regular run that ended early is offered it: a finish is offered the long run
 * (src/ui/long-run-offer.ts), and a Daily, a `?seed=` practice run and a long
 * run keep their own way back.
 */
export function meadowOfferFor(run: MeadowOfferRun): MeadowOfferPlace | null {
  if (run.testMode || run.finished || run.daily || run.practice) return null;
  return run.hasFinish ? 'more' : 'tip';
}

const TITLE = 'Practice on the open meadow';
const CAPTION = 'No rocks or trees · not timed';

/** The words on the control, for tests and screen readers. */
export function meadowOfferCopy(): { title: string; caption: string } {
  return { title: TITLE, caption: CAPTION };
}

/** Build the control. `onStart` swaps the scene for the meadow. */
export function createMeadowOffer(place: MeadowOfferPlace, onStart: () => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.id = 'meadowOffer';
  button.className = `meadow-offer meadow-offer-${place}`;
  const title = document.createElement('strong');
  title.textContent = TITLE;
  const caption = document.createElement('span');
  caption.textContent = CAPTION;
  button.append(title, caption);
  button.setAttribute('aria-label', `${TITLE}. ${CAPTION}`);

  function activate() {
    // One scene swap per sheet: a second click must not start a second build.
    button.disabled = true;
    onStart();
  }

  button.addEventListener('click', activate);
  return {
    element: button,
    place,
    dispose() {
      button.removeEventListener('click', activate);
      button.remove();
    },
  };
}
