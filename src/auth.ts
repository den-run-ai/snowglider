// auth.ts - Firebase Authentication module for SnowGlider
// Uses Firebase modular SDK (popup-based federated sign-in + anonymous guest)
//
// Phase 3.8 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file). The module keeps its existing Firebase-typed
// JSDoc (`@param`/`@returns` with `import('firebase/auth').*` etc.) — TypeScript
// reads JSDoc type annotations in `.ts` files too, so the popup-only auth flow and
// the localStorage fallback stay byte-for-byte unchanged (no TS syntax added).
// It still loads via firebase-bootstrap's `<script src="src/auth.js">` (Vite-dev
// resolves `.js`->`.ts`; the build emits `dist/src/auth.js`), and the headless
// auth test reads `src/auth.ts` now (Node does not remap `.js`->`.ts`).

// Prevent Firebase from trying to auto-init via init.json that gives 404 on GitHub Pages
window.FIREBASE_MANUAL_INIT = true;
window.__FIREBASE_DEFAULTS__ = {}; // Ensure this exists early

/**
 * Firebase Authentication Module for SnowGlider
 *
 * This module handles user authentication and profile management. Score tracking
 * and leaderboard functionality have been moved to scores.js.
 *
 * Sign-in methods (all popup-based; see PROVIDER_BUTTONS + signInAsGuest):
 * - Google, GitHub, and Apple via signInWithPopup
 * - Anonymous "play as guest" via signInAnonymously
 * - Guests upgrade in place via linkWithPopup so their uid/best-time carries over
 *
 * Provider availability is gated by the Firebase console: GitHub needs an OAuth
 * app, Apple needs an Apple Service ID (paid Apple Developer Program). A button
 * absent from the DOM is simply skipped, so the markup can ship a provider before
 * it is enabled server-side without breaking sign-in.
 *
 * Features:
 * - Multi-provider authentication with signInWithPopup / signInAnonymously
 * - User profile management
 * - Integration with ScoresModule for best time tracking
 */

// Service instances initialized by initializeAuth
let auth: Auth | null = null;
let firestore: Firestore | null = null;
let analytics: Analytics | null = null;
let currentUser: User | null = null;
let firebaseApp: FirebaseApp | null = null; // Keep track of the app instance
let authInitialization = 0;
let authSession = 0;
let unsubscribeAuth: (() => void) | null = null;
let syncUserTimer: ReturnType<typeof setTimeout> | null = null;
let accountRestoreOnlineListenerBound = false;
const boundAuthButtons = new WeakSet<HTMLElement>();
const boundAuthContainers = new WeakSet<HTMLElement>();
// Some provider collisions do not include a reusable credential. Remember only
// which button needs a fresh popup gesture; never retain an OAuth token here.
let existingAccountRetry: { uid: string; buttonId: string } | null = null;

function invalidateUserSync(): number {
  authSession += 1;
  if (syncUserTimer !== null) clearTimeout(syncUserTimer);
  syncUserTimer = null;
  existingAccountRetry = null;
  return authSession;
}

function isCurrentUserSession(user: User, session: number): boolean {
  return session === authSession && currentUser?.uid === user.uid && !currentUser.isAnonymous;
}

// Import Firebase modules
import {
  getAuth,
  GoogleAuthProvider,
  GithubAuthProvider,
  OAuthProvider, // Apple (and other generic OAuth) via OAuthProvider('apple.com')
  signInWithPopup, // Popup flow for every federated provider
  signInWithCredential, // Reuse an existing account's credential after a guest-link collision
  signInAnonymously, // "Play as guest" — no account required
  linkWithPopup, // Upgrade a guest in place so their uid + progress carries over
  signOut as firebaseSignOut,
  onAuthStateChanged,
  setPersistence,
  browserLocalPersistence,
  type User,
  type Auth,
  type AuthProvider,
  type UserCredential,
  type OAuthCredential,
} from "https://www.gstatic.com/firebasejs/11.5.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  serverTimestamp,
  type Firestore
} from "https://www.gstatic.com/firebasejs/11.5.0/firebase-firestore.js";
import { getAnalytics, initializeAnalytics, logEvent, type Analytics } from "https://www.gstatic.com/firebasejs/11.5.0/firebase-analytics.js";
import { initializeApp, type FirebaseApp, type FirebaseOptions, type FirebaseError } from "https://www.gstatic.com/firebasejs/11.5.0/firebase-app.js";
import ScoresModule from "./scores.js";
import { DIFFICULTIES, userBestTimeField, type Difficulty } from "./difficulty.js";
import { scheduleRunPerformance } from "./run-performance.js";
import { shouldCollectAnalytics, withTrafficTag } from "./analytics-env.js";

/** Promise rejections are untrusted: Firebase errors normally expose string
 * code/message fields, but network shims and failures can reject with anything. */
function readAuthError(error: unknown): { code: string | null; message: string } {
  const fields = error !== null && typeof error === 'object'
    ? error as Record<string, unknown> : {};
  return {
    code: typeof fields.code === 'string' ? fields.code : null,
    message: typeof fields.message === 'string' ? fields.message
      : typeof error === 'string' ? error : 'Unknown error. Please try again.',
  };
}

/** Optional telemetry must not turn a successful sign-in/guest upgrade into a
 * failure or prevent the linked account from reaching the scoring/UI layer. */
function logAnalyticsEvent(name: string, params?: Record<string, unknown>): void {
  try { if (analytics) logEvent(analytics, name, withTrafficTag(params)); }
  catch { /* the optional analytics service must never interrupt authentication */ }
}

/** Parameters in the tag configuration go out with every event on the page. Put
 * the traffic tag there, so the SDK's own page views, sessions and engagement
 * carry it like the gameplay events do. */
function startAnalytics(app: FirebaseApp): Analytics {
  try { return initializeAnalytics(app, { config: withTrafficTag() }); }
  // Analytics was already started for this app with other settings. Reuse it.
  catch { return getAnalytics(app); }
}

// Initialize Firebase Auth
function initializeAuth(firebaseConfig: FirebaseOptions) {
  const initialization = ++authInitialization;
  unsubscribeAuth?.();
  unsubscribeAuth = null;
  invalidateUserSync();
  currentUser = null;
  ScoresModule.setCurrentUser(null);
  try {
    // Initialize Firebase app and services
    console.log("Initializing new Firebase app instance in AuthModule");
    // Ensure __FIREBASE_DEFAULTS__ is set to prevent auto-init attempts
    if (!window.__FIREBASE_DEFAULTS__) {
        window.__FIREBASE_DEFAULTS__ = {};
    }
    window.__FIREBASE_DEFAULTS__.config = firebaseConfig;
    window.__FIREBASE_DEFAULTS__._authTokenSyncURL = null; // Prevent token sync attempts

    firebaseApp = initializeApp(firebaseConfig);
    console.log("Firebase App initialized successfully.");

    // Initialize services with error handling
    try {
      auth = getAuth(firebaseApp);
      console.log("Firebase Auth service obtained.");
    } catch (e) {
      console.error("Failed to initialize Auth:", e);
      auth = null; // Ensure auth is null if initialization fails
    }

    // Initialize Firestore (skip on localhost/file protocol)
    const isTrulyLocal = window.location.protocol === 'file:' ||
                         (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    console.log(`Environment Check: Protocol=${window.location.protocol}, Hostname=${window.location.hostname}, isTrulyLocal=${isTrulyLocal}`);

    if (!isTrulyLocal && auth) { // Only init Firestore if not local AND auth succeeded
      try {
        firestore = getFirestore(firebaseApp);
        console.log("Firestore initialized for remote host");
      } catch (e) {
        console.error("Failed to initialize Firestore:", e);
        firestore = null; // Ensure firestore is null if initialization fails
      }
    } else {
      console.warn(`Skipping Firestore: ${isTrulyLocal ? 'Local environment' : 'Auth failed'}`);
      firestore = null;
    }

    // Analytics is independent of Auth, but only public production hosts may
    // initialize it (including the SDK's automatic page-view/session collection).
    if (!isTrulyLocal && shouldCollectAnalytics(window.location.hostname)) {
      try {
        analytics = startAnalytics(firebaseApp);
        console.log("Firebase Analytics service obtained.");
      } catch (e) {
        console.error("Failed to initialize Analytics:", e);
        analytics = null; // Ensure analytics is null if initialization fails
      }
    } else {
        console.log('Skipping Analytics: Non-production environment');
        analytics = null;
    }

    // Publish a minimal analytics seam on window so the game page (index.html) can log
    // events without importing Firebase. The game's existing callers
    // (game_start / game_over / game_reset in snowglider/result-overlay/lifecycle) and the
    // diagnostics telemetry sink all read `window.firebaseModules.logEvent` — but only
    // auth.html populated it, so on the main page those calls silently no-oped. Bind a
    // thin wrapper to the real Analytics instance here so they actually deliver. The
    // wrapper reads the module-scoped `analytics` at call time, so it self-disables if
    // Analytics is later cleared, and is guarded so a logging failure never throws into a
    // caller.
    if (typeof window !== 'undefined' && analytics) {
      window.firebaseModules = Object.assign(window.firebaseModules || {}, {
        logEvent: logAnalyticsEvent
      });
      scheduleRunPerformance(firebaseApp, window.firebaseModules);
      // Menu events can precede both the scene mount and the auth observer.
      try { window.dispatchEvent(new window.Event('snowglider:analytics-ready')); }
      catch { /* An optional notification must never block sign-in. */ }
    }

    // Initialize ScoresModule with Firestore and Analytics instances
    ScoresModule.initializeScores(firestore, analytics);

    // Set up auth persistence and state observer
    if (auth) {
      console.log("Setting auth persistence...");
      setPersistence(auth, browserLocalPersistence)
        .then(() => console.log("Auth persistence set to browserLocalPersistence."))
        .catch(e => console.error("Error setting persistence:", e));

      // Set up auth state observer - This handles UI updates after login/logout
      console.log("Attaching onAuthStateChanged listener..."); // Log before attaching
      unsubscribeAuth = onAuthStateChanged(auth, user => {
        if (initialization !== authInitialization) return;
        console.log(">>> onAuthStateChanged triggered <<<"); // Log entry into the callback
        if (user) {
          handleSignedInUser(user);
        } else {
          handleSignedOutUser();
        }
      });
      console.log("onAuthStateChanged listener attached successfully."); // Confirm attachment
    } else {
      // Handle case where auth failed to initialize
      console.error("Auth service failed to initialize. Auth features disabled.");
      handleSignedOutUser();
    }
  } catch (e) {
    // Catch errors during initializeApp or other setup steps
    const err = readAuthError(e);
    console.error("Firebase setup failed:", err.message, e instanceof Error ? e.stack : undefined);
    auth = firestore = analytics = null; // Ensure services are null on failure
    ScoresModule.initializeScores(null, null);
    handleSignedOutUser();
  }

  // Set up login/logout buttons (even if auth failed, to avoid errors)
  setupAuthButtons();
  if (!accountRestoreOnlineListenerBound) {
    accountRestoreOnlineListenerBound = true;
    window.addEventListener('online', restoreAccountBestsAfterReconnect);
  }
  // The initial markup disables providers while their handlers are loading.
  // Authentication is optional, so game startup does not wait for this module.
  resetAuthButtons();
}

// Broadcast a signed-in-state change so read-only consumers (e.g. the start-screen
// onboarding UI in src/ui/start-menu.ts) can refresh without duplicating the auth
// wiring or hooking the internal onAuthStateChanged listener. Fired on both login
// and logout, after the auth/profile UI and ScoresModule have been updated.
// Guarded so a missing/odd window (tests, non-DOM hosts) can't break auth flow.
function notifyAuthChanged() {
  try {
    window.dispatchEvent(new CustomEvent('snowglider:auth-changed'));
  } catch (e) {
    console.warn("Could not dispatch snowglider:auth-changed event:", e);
  }
}

// Apply the signed-in state. Shared by the onAuthStateChanged listener and the
// guest-upgrade path (linkWithPopup keeps the same uid and may not re-fire the
// observer), so both routes drive identical UI + scoring updates.
function handleSignedInUser(user: User) {
  console.log("Auth state changed: User IS signed in",
    user.isAnonymous ? '(anonymous guest)' : '');
  const session = invalidateUserSync();
  currentUser = user;

  // Anonymous guests are intentionally kept OUT of Firestore and the global
  // leaderboard: they have no displayName/email and would show up as "Anonymous".
  // We tell ScoresModule there is no signed-in user, so a guest's best time is
  // tracked locally (localStorage) only. When they later upgrade to a real
  // provider (linkWithPopup, same uid), this runs again with isAnonymous === false
  // and an explicit result-screen save can attach their finish to the account.
  if (user.isAnonymous) {
    // Keep the provider buttons (#authUI) visible so the guest can upgrade IN
    // PLACE via linkWithPopup — those buttons are the only entry point to the
    // upgrade flow, so the full logged-in chrome (which hides #authUI) would make
    // it unreachable. Show a lightweight "Guest" indicator + logout alongside.
    updateUIForGuestUser();
    ScoresModule.setCurrentUser(null);
  } else {
    updateUIForLoggedInUser(user);
    // Update user in ScoresModule AFTER UI updates to ensure proper sequence
    ScoresModule.setCurrentUser(user);
    // Always reconcile a real user's data on sign-in — even when Firestore is currently
    // null. syncUserData now backfills the local bests independently of the profile write
    // (confirm-or-queue), so a restored user with a pending ranked best is never dropped
    // just because Firestore isn't ready yet (Codex #362). Small delay to let auth settle.
    syncUserTimer = setTimeout(() => {
      syncUserTimer = null;
      if (isCurrentUserSession(user, session)) syncUserData(user, session);
    }, 100);
  }

  resetAuthButtons(); // Ensure buttons are in default state after successful login
  notifyAuthChanged(); // Let read-only consumers (e.g. start screen) refresh
  console.log("Finished processing signed-in state.");
}

// Apply the signed-out state (also covers a failed/cleared session).
function handleSignedOutUser() {
  console.log("Auth state changed: User IS signed out");
  invalidateUserSync();
  currentUser = null;
  ScoresModule.setCurrentUser(null); // Clear user in ScoresModule
  updateUIForLoggedOutUser();
  resetAuthButtons(); // Ensure buttons are in default state after logout
  notifyAuthChanged(); // Let read-only consumers (e.g. start screen) refresh
  console.log("Finished processing signed-out state.");
}

// --- Generated avatar (random color + content) for users without a photo ---
// Snow-themed glyphs used when there's no name to derive initials from (e.g. an
// anonymous guest). The pick + color are deterministic from a seed, so they stay
// stable for the session but vary between users.
const AVATAR_GLYPHS = ['⛄', '🎿', '🏂', '❄️', '🏔️', '🐧', '🧣', '🌨️'];

function hashString(seed: string): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) {
    h = (h * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(h);
}

// Deterministic, pleasant background color from a seed string.
function avatarColor(seed: string): string {
  return `hsl(${hashString(seed) % 360}, 60%, 45%)`;
}

// Up to two initials from a display name or email local-part.
function avatarInitials(name: string): string {
  const base = name.replace(/@.*/, '').replace(/[^A-Za-z0-9]+/g, ' ').trim();
  const parts = base.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0]![0]! + parts[1]![0]!).toUpperCase();
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return '';
}

// Paint #profileAvatar: the real photo if present, otherwise a generated avatar
// with a random color plus either the user's initials or a random snow glyph.
function renderAvatar(el: HTMLElement, user: {
  isAnonymous?: boolean; uid?: string | undefined;
  displayName?: string | null; email?: string | null; photoURL?: string | null;
}) {
  const seed = user.uid || user.displayName || user.email || 'guest';
  el.textContent = '';
  el.style.backgroundImage = '';
  el.classList.add('avatar');
  el.style.display = 'flex';

  if (!user.isAnonymous && user.photoURL) {
    el.style.backgroundImage = `url("${user.photoURL}")`;
    el.style.backgroundSize = 'cover';
    el.style.backgroundPosition = 'center';
    el.style.backgroundColor = 'transparent';
    return;
  }

  el.style.backgroundColor = avatarColor(seed);
  const name = user.isAnonymous ? '' : (user.displayName || user.email || '');
  el.textContent = avatarInitials(name) || AVATAR_GLYPHS[hashString(seed) % AVATAR_GLYPHS.length]!;
}

// Update UI when a real (non-anonymous) user is logged in: show the compact avatar
// chip + name + logout, and fold the provider buttons away entirely.
function updateProfileDisclosure(guest: boolean, expanded = false): void {
  const chip = document.getElementById('profileChip');
  if (!chip) return;
  chip.setAttribute('aria-label', guest ? 'Sign-in options for Guest' : 'Signed-in account');
  if (guest) {
    chip.removeAttribute('disabled');
    chip.setAttribute('aria-controls', 'authUI');
    chip.setAttribute('aria-expanded', String(expanded));
  } else {
    chip.setAttribute('disabled', ''); // signed-in chip is an identity, not an action
    chip.removeAttribute('aria-controls');
    chip.removeAttribute('aria-expanded');
  }
}

function updateUIForLoggedInUser(user: User) {
  const authUI = document.getElementById('authUI');
  const profileUI = document.getElementById('profileUI');
  const profileName = document.getElementById('profileName');
  const profileAvatar = document.getElementById('profileAvatar');

  if (!authUI || !profileUI) {
    console.error("updateUIForLoggedInUser: Could not find authUI or profileUI elements!");
    return;
  }

  authUI.style.display = 'none';     // login options folded once signed in
  profileUI.style.display = 'flex';
  profileUI.classList.remove('guest', 'expanded');
  if (profileName) profileName.textContent = user.displayName || user.email || '';
  if (profileAvatar) renderAvatar(profileAvatar, user);
  updateProfileDisclosure(false);
}

// Update UI when user is logged out: provider buttons visible, profile hidden.
function updateUIForLoggedOutUser() {
  const authUI = document.getElementById('authUI');
  const profileUI = document.getElementById('profileUI');

  if (!authUI || !profileUI) return;

  authUI.style.display = 'flex';
  profileUI.style.display = 'none';
  profileUI.classList.remove('guest', 'expanded');
  updateProfileDisclosure(false);
}

// Update UI for an anonymous "guest" session. The login options are FOLDED behind
// the avatar chip so the panel isn't cluttered, but stay reachable: clicking the
// chip toggles #authUI back on, where a provider click upgrades the guest in place
// (linkWithPopup, same uid). A "Guest" label + logout remain visible.
function updateUIForGuestUser() {
  const authUI = document.getElementById('authUI');
  const profileUI = document.getElementById('profileUI');
  const profileName = document.getElementById('profileName');
  const profileAvatar = document.getElementById('profileAvatar');

  if (!authUI || !profileUI) {
    console.error("updateUIForGuestUser: Could not find authUI or profileUI elements!");
    return;
  }

  // Only FOLD the provider buttons when there's a chip to unfold them again.
  // Pages without #profileChip (e.g. the standalone auth.html, or any future host)
  // keep #authUI visible so the in-place guest upgrade stays reachable.
  const hasChip = !!document.getElementById('profileChip');
  authUI.style.display = hasChip ? 'none' : 'flex';
  profileUI.style.display = 'flex';
  profileUI.classList.toggle('guest', hasChip); // caret hint only when foldable
  profileUI.classList.remove('expanded');
  if (profileName) profileName.textContent = 'Guest';
  if (profileAvatar) renderAvatar(profileAvatar, { isAnonymous: true, uid: currentUser?.uid });
  updateProfileDisclosure(true);
}

// Reveal the same provider controls from a completed run. Moving the auth panel
// into a dialog does not replace its buttons or navigate away from the run. The
// provider itself still opens only from its own click/touch gesture.
function openSignIn(): void {
  if (currentUser && !currentUser.isAnonymous) return;
  const container = document.getElementById('authContainer');
  if (container) {
    container.hidden = false;
    container.inert = false;
    container.classList.remove('collapsed');
    container.removeAttribute('aria-hidden');
  }
  const authUI = document.getElementById('authUI');
  if (!authUI) return;
  authUI.hidden = false;
  authUI.inert = false;
  authUI.removeAttribute('aria-hidden');
  authUI.style.display = 'flex';
  if (currentUser?.isAnonymous) {
    document.getElementById('profileUI')?.classList.add('expanded');
    updateProfileDisclosure(true, true);
  }
  const firstProvider = PROVIDER_BUTTONS.map(({ id }) =>
    document.getElementById(id) as HTMLButtonElement | null
  ).find(button => button && !button.disabled);
  firstProvider?.focus();
}

// Provider metadata for the buttons in #authUI. Each federated provider maps a
// button id -> default label + analytics method + a factory that builds a fresh
// Firebase auth provider (providers are single-use, so we build one per sign-in).
// The anonymous `guestLoginBtn` has no provider and is wired separately.
type ProviderButton = {
  id: string;
  label: string;   // full label / accessible text (also the fallback for plain buttons)
  short: string;   // compact label shown under the brand icon in #authUI
  method: string;
  makeProvider: () => AuthProvider;
  credentialFromError: (error: FirebaseError) => OAuthCredential | null;
};

const PROVIDER_BUTTONS: ProviderButton[] = [
  {
    id: 'loginBtn',
    label: 'Sign in with Google',
    short: 'Google',
    method: 'GooglePopup',
    credentialFromError: error => GoogleAuthProvider.credentialFromError(error),
    makeProvider: () => {
      const provider = new GoogleAuthProvider();
      provider.addScope('profile');
      provider.addScope('email');
      provider.setCustomParameters({ prompt: 'select_account' }); // Prompt account picker
      return provider;
    }
  },
  {
    id: 'githubLoginBtn',
    label: 'Sign in with GitHub',
    short: 'GitHub',
    method: 'GitHubPopup',
    credentialFromError: error => GithubAuthProvider.credentialFromError(error),
    makeProvider: () => {
      const provider = new GithubAuthProvider();
      provider.addScope('read:user'); // Public profile only; no repo scopes
      return provider;
    }
  },
  {
    id: 'appleLoginBtn',
    label: 'Sign in with Apple',
    short: 'Apple',
    method: 'ApplePopup',
    credentialFromError: error => OAuthProvider.credentialFromError(error),
    makeProvider: () => {
      const provider = new OAuthProvider('apple.com');
      provider.addScope('email');
      provider.addScope('name');
      return provider;
    }
  }
];

const GUEST_BUTTON = { id: 'guestLoginBtn', label: 'Play as Guest', short: 'Guest' };

// Every auth button that should be enabled/disabled/reset together.
function allAuthButtonMeta() {
  return [...PROVIDER_BUTTONS, GUEST_BUTTON];
}

// Set a button's visible label without clobbering its icon. Icon buttons (#authUI
// in index.html) hold an inline brand <svg> + a `.provider-label` span, so we write
// to that span; plain text buttons (auth.html, the test DOM) have no span, so we
// fall back to textContent.
function setButtonLabel(btn: HTMLElement, text: string) {
  const labelEl = btn.querySelector('.provider-label');
  if (labelEl) labelEl.textContent = text;
  else btn.textContent = text;
}

// Reset all present auth buttons to their default, enabled state. (Replaces the
// old single-button resetLoginButton; a missing button id is simply skipped.)
function resetAuthButtons() {
  allAuthButtonMeta().forEach((meta) => {
    const btn = document.getElementById(meta.id) as HTMLButtonElement | null;
    if (!btn) return;
    // Icon buttons restore the short label under the icon; plain buttons restore
    // the full label.
    setButtonLabel(btn, btn.querySelector('.provider-label') ? meta.short : meta.label);
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    btn.classList.remove('signing-in');
    btn.classList.remove('retry-auth'); // legacy redirect-retry class
  });
}

// Mark a sign-in as in flight: disable every auth button (so a second provider
// can't open a competing popup) and flag the active one as signing in. Icon buttons
// keep their icon and show the busy state via the `.signing-in` class; plain text
// buttons swap to "Signing In...".
function setAuthButtonsBusy(activeBtn: HTMLButtonElement) {
  allAuthButtonMeta().forEach(({ id }) => {
    const btn = document.getElementById(id) as HTMLButtonElement | null;
    if (!btn) return;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    if (btn === activeBtn) {
      btn.classList.add('signing-in');
      if (!btn.querySelector('.provider-label')) btn.textContent = 'Signing In...';
    }
  });
}

// Shared sign-in error handling for every provider and the guest path.
function handleSignInError(reason: unknown) {
  const error = readAuthError(reason);
  console.error("Sign-in error:", error.code, error.message);
  if (error.code === 'auth/popup-blocked') {
    alert('Your browser blocked the sign-in window. Allow pop-ups for SnowGlider, then try again.');
  } else if (error.code === 'auth/popup-closed-by-user' ||
             error.code === 'auth/cancelled-popup-request') {
    // Benign: the user closed the popup, or a second sign-in superseded this one
    // (rapid double-tap). Don't alert — just allow a retry.
    console.log('Sign-in cancelled (popup closed or superseded):', error.code);
  } else if (error.code === 'auth/account-exists-with-different-credential') {
    // The email is already linked to a different provider.
    alert('This email is already linked to another sign-in option. ' +
          'Use that option to continue.');
  } else if (error.code === 'auth/operation-not-allowed') {
    // The provider isn't enabled in the Firebase console yet (e.g. Apple before
    // its Service ID is set up). Show a friendly message instead of the raw error.
    alert("That sign-in method isn't available yet. Please use another option.");
  } else {
    alert('We couldn’t sign you in. Try again, or choose another sign-in option.');
  }
  resetAuthButtons(); // Re-enable buttons on any error to allow a retry
}

// Federated (Google/GitHub/Apple) popup sign-in. If the current user is an
// anonymous guest we LINK the credential to their uid (upgrade in place) so their
// session and best time carry over; if that provider account already exists we
// fall back to a normal sign-in (the local best time still reconciles through
// syncUserData on the resulting auth-state change).
function runProviderSignIn(meta: ProviderButton, btn: HTMLButtonElement) {
  if (btn.disabled) return;
  if (!auth) {
    alert('Sign-in is unavailable right now. You can still start a run without signing in.');
    resetAuthButtons();
    return;
  }
  if (window.navigator.onLine === false) {
    alert('You are offline. Your run stays on this device; reconnect to sign in and save it to your account.');
    return;
  }

  const flowAuth = auth;
  const initialization = authInitialization;
  const session = authSession;
  const guest = flowAuth.currentUser;
  const existingAccount = !!guest && existingAccountRetry?.uid === guest.uid
    && existingAccountRetry.buttonId === meta.id;
  existingAccountRetry = null;
  const upgrading = !!guest?.isAnonymous && !existingAccount;
  setAuthButtonsBusy(btn);
  const provider = meta.makeProvider();
  let linkedInPlace = false;
  const stillActive = () => initialization === authInitialization && auth === flowAuth;

  const flow: Promise<UserCredential | null> = upgrading
    ? linkWithPopup(guest, provider)
      .then(result => { linkedInPlace = true; return result; })
      .catch((error: unknown) => {
        if (!stillActive() || session !== authSession) return null;
        const { code } = readAuthError(error);
        if (code !== 'auth/credential-already-in-use' && code !== 'auth/email-already-in-use') throw error;
        let credential: OAuthCredential | null = null;
        try { credential = meta.credentialFromError(error as FirebaseError); }
        catch { /* malformed/unavailable credentials require a fresh user gesture */ }
        if (credential) return signInWithCredential(flowAuth, credential);
        // An awaited popup failure has lost transient user activation on mobile.
        // A second popup must be initiated by a NEW tap, not this promise callback.
        existingAccountRetry = { uid: guest.uid, buttonId: meta.id };
        resetAuthButtons();
        alert(`This ${meta.short} account already exists. Choose ${meta.short} again to sign in and save your run.`);
        openSignIn();
        return null;
      })
    : signInWithPopup(flowAuth, provider);

  flow.then(result => {
    if (!result || !stillActive() || (session !== authSession && currentUser?.uid !== result.user.uid)) return;
    logAnalyticsEvent('login', { method: meta.method });
    if (linkedInPlace && (session === authSession || currentUser?.uid === result.user.uid)) {
      handleSignedInUser(result.user);
    }
  }).catch(error => {
    if (stillActive() && session === authSession) handleSignInError(error);
  });
}

// Anonymous "play as guest" — no account, no popup. onAuthStateChanged then runs
// with isAnonymous === true, which keeps the guest out of the global leaderboard.
function signInAsGuest(btn: HTMLButtonElement) {
  if (btn.disabled) return;

  if (!auth) {
    console.error("Auth service not available. Cannot start guest session.");
    alert('Sign-in is unavailable right now. You can still start a run without signing in.');
    resetAuthButtons();
    return;
  }

  if (window.navigator.onLine === false) {
    alert('You are offline. You can play now without signing in; your best times stay on this device.');
    return;
  }
  const flowAuth = auth;
  const initialization = authInitialization;
  const session = authSession;
  setAuthButtonsBusy(btn);
  console.log("Guest sign-in initiated (anonymous).");
  signInAnonymously(flowAuth)
    .then(result => {
      if (initialization !== authInitialization || auth !== flowAuth
          || (session !== authSession && currentUser?.uid !== result.user.uid)) return;
      logAnalyticsEvent('login', { method: 'Anonymous' });
    })
    .catch(error => {
      if (initialization === authInitialization && auth === flowAuth && session === authSession) {
        handleSignInError(error);
      }
    });
}

// Bind click + touchend for an auth button. We bind both because, on the game
// page, controls.js installs a document-level touchstart preventDefault that
// suppresses the synthetic click — so touch sign-in must also fire from 'touchend',
// which is still a valid popup user-activation gesture. onActivate preventDefaults
// (so a tap won't also emit a click) and each sign-in path bails while the button
// is disabled, so the pair can't open two popups. 'touchend' (not 'touchstart') is
// deliberate: touchstart fires before the tap completes and is a weaker popup
// gesture on iOS.
function bindAuthButton(id: string, handler: (btn: HTMLButtonElement) => void) {
  const btn = document.getElementById(id) as HTMLButtonElement | null;
  if (!btn || boundAuthButtons.has(btn)) return;
  boundAuthButtons.add(btn);
  const onActivate = (e: Event) => {
    if (e) e.preventDefault();
    handler(btn);
  };
  btn.addEventListener('click', onActivate);
  btn.addEventListener('touchend', onActivate, { passive: false });
}

// Set up login/logout button handlers
function setupAuthButtons() {
  // Federated provider buttons (Google always present; GitHub/Apple optional).
  PROVIDER_BUTTONS.forEach(meta => {
    bindAuthButton(meta.id, btn => runProviderSignIn(meta, btn));
  });
  // Anonymous guest button (optional).
  bindAuthButton(GUEST_BUTTON.id, signInAsGuest);

  // Profile chip: in guest mode it folds/unfolds the provider buttons (#authUI) so
  // a guest can reveal the "sign in to save" upgrade options. For a fully signed-in
  // user it does nothing (login options stay hidden).
  const profileChip = document.getElementById('profileChip');
  if (profileChip && !boundAuthButtons.has(profileChip)) {
    boundAuthButtons.add(profileChip);
    const toggleGuestUpgrade = (e: Event) => {
      if (e) e.preventDefault();
      if (!currentUser || !currentUser.isAnonymous) return;
      const authUI = document.getElementById('authUI');
      const profileUI = document.getElementById('profileUI');
      if (!authUI) return;
      const collapsed = authUI.style.display === 'none';
      authUI.style.display = collapsed ? 'flex' : 'none';
      updateProfileDisclosure(true, collapsed);
      if (profileUI) profileUI.classList.toggle('expanded', collapsed);
    };
    profileChip.addEventListener('click', toggleGuestUpgrade);
    profileChip.addEventListener('touchend', toggleGuestUpgrade, { passive: false });
  }
  const authContainer = document.getElementById('authContainer');
  if (authContainer && !boundAuthContainers.has(authContainer)) {
    boundAuthContainers.add(authContainer);
    authContainer.addEventListener('keydown', (event) => {
      const chip = document.getElementById('profileChip');
      if (event.key !== 'Escape' || chip?.getAttribute('aria-expanded') !== 'true') return;
      const authUI = document.getElementById('authUI');
      if (authUI) authUI.style.display = 'none';
      document.getElementById('profileUI')?.classList.remove('expanded');
      updateProfileDisclosure(true);
      chip.focus();
      event.stopPropagation();
    });
  }

  // Logout button. Bind click + touchend, mirroring bindAuthButton. The OLD code
  // bound a touchstart handler that ONLY called preventDefault() (no logout) plus a
  // click handler — so on mobile the tap's touchstart preventDefault suppressed the
  // synthesized click and logout never ran (the button was dead on touch). touchend
  // is the tap-complete gesture; its preventDefault() stops the duplicate click, and
  // the `disabled` guard means the click/touchend pair can't sign out twice.
  const logoutBtn = document.getElementById('logoutBtn') as HTMLButtonElement;
  if (logoutBtn && !boundAuthButtons.has(logoutBtn)) {
    boundAuthButtons.add(logoutBtn);
    const onLogout = (e: Event) => {
      if (e) e.preventDefault();

      // Check if auth is available before attempting logout
      if (!auth) {
        console.error("Auth service not available. Cannot sign out.");
        // UI should already reflect signed-out state if auth failed init
        return;
      }
      if (logoutBtn.disabled) return; // a sign-out is already in flight

      // Update button state during sign-out
      logoutBtn.textContent = 'Signing Out...';
      logoutBtn.disabled = true;

      // Sign out using Firebase function
      firebaseSignOut(auth)
        .then(() => {
            // Success is primarily handled by onAuthStateChanged listener
            console.log("Successfully signed out via button.");
        })
        .catch((error: unknown) => {
            console.error("Logout error:", error);
            alert('We couldn’t sign you out. Please try again.'); // Inform user of logout error
        })
        .finally(() => {
          // Reset button state regardless of success/failure
          // Note: onAuthStateChanged will also trigger UI updates
          logoutBtn.disabled = false;
          logoutBtn.textContent = 'Logout';
        });
    };

    logoutBtn.addEventListener('click', onLogout);
    logoutBtn.addEventListener('touchend', onLogout, { passive: false });
  }
}

// Restore only this account's already-owned bests. The device-wide personal best
// may belong to a different skier on a shared device; it is never evidence of
// account ownership. Claiming a guest finish is an explicit result-screen save.
function backfillRankedLocalBestsWithRetry(user: User): void {
  if (user.isAnonymous) return;
  for (const cfg of DIFFICULTIES) {
    if (!cfg.ranked) continue;
    const bestTime = ScoresModule.getLocalBestForUser(cfg.id, user.uid);
    if (bestTime === null || !ScoresModule.isValidScoreTime(bestTime, cfg.id)) continue;
    void ScoresModule.syncBestTimeWithRetry(user.uid, bestTime, cfg.id);
  }
}

// Populate an account's current-version bests on a new device, independently of
// the profile write and local backfill. The shared device PB is never changed.
async function restoreRemoteAccountBests(user: User, session: number, db: Firestore): Promise<void> {
  try {
    const snapshot = await getDoc(doc(db, 'users', user.uid));
    if (!isCurrentUserSession(user, session) || !snapshot.exists()) return;
    const value: unknown = snapshot.data();
    if (!value || typeof value !== 'object') return;
    const data = value as Record<string, unknown>;
    let restored = false;
    for (const cfg of DIFFICULTIES) {
      if (!cfg.ranked) continue;
      const time = data[userBestTimeField(cfg.id)];
      if (ScoresModule.isValidScoreTime(time, cfg.id) &&
          ScoresModule.rememberAccountBest(user.uid, time, cfg.id)) restored = true;
    }
    if (restored) {
      window.dispatchEvent(new CustomEvent('snowglider:account-bests-changed', {
        detail: { userId: user.uid }
      }));
    }
  } catch (error) {
    if (!isCurrentUserSession(user, session)) return;
    // A failed read must not cancel an owned local save or the profile update.
    console.warn('Could not restore account bests:', error);
  }
}

// A new device may have no pending local writes to drive the score queue's online
// retry. Fetch its account bests when connectivity returns without repeating the
// profile write; every response still belongs to the captured auth session.
function restoreAccountBestsAfterReconnect(): void {
  const user = currentUser;
  const session = authSession;
  if (!user || user.isAnonymous || window.navigator.onLine === false) return;
  if (!firestore && !reinitializeFirestore()) return;
  if (firestore && isCurrentUserSession(user, session)) {
    void restoreRemoteAccountBests(user, session, firestore);
  }
}

// Reconcile a signed-in user on auth restore. Score backfill is INDEPENDENT of profile
// persistence: it always runs first (confirm-or-queue). Remote bests are read and the
// profile doc is written independently when Firestore is available, so neither request
// can strand a local score or prevent a new device from loading its account bests.
function syncUserData(user: User, session: number) {
  if (!isCurrentUserSession(user, session)) return;

  // Score sync first, and unconditionally — never gated by the profile write below.
  backfillRankedLocalBestsWithRetry(user);

  if (!firestore) {
    console.log("Skipping user profile sync (Firestore unavailable); local bests routed to the pending queue.");
    return;
  }

  try {
    void restoreRemoteAccountBests(user, session, firestore);
    const userDocRef = doc(firestore, 'users', user.uid);
    // Use setDoc with merge:true to create or update user profile.
    setDoc(userDocRef, {
      displayName: user.displayName,
      photoURL: user.photoURL,
      lastLogin: serverTimestamp() // Record last login time
    }, { merge: true })
    .then(() => {
      console.log("User data synced/updated in Firestore.");
    })
    .catch((error: unknown) => {
      if (!isCurrentUserSession(user, session)) return;
      console.error("Error saving user data to Firestore:", error);
      // Handle potential Firestore unavailability errors. Score backfill already ran above,
      // so disabling Firestore here no longer risks dropping the player's local bests.
      const { code } = readAuthError(error);
      if (code === 'permission-denied' || code === 'unavailable' ||
          code === 'failed-precondition') {
        console.warn("Firestore became unavailable during user data sync. Disabling Firestore features.");
        firestore = null; // Disable Firestore for subsequent operations
        ScoresModule.initializeScores(null, analytics);
        notifyAuthChanged(); // The view preserves its selected leaderboard tier.
      }
    });
  } catch (error) {
    // Catch synchronous errors, though unlikely here.
    if (!isCurrentUserSession(user, session)) return;
    console.error("Unexpected error in syncUserData:", error);
    firestore = null; // Assume Firestore is problematic
    ScoresModule.initializeScores(null, analytics);
    notifyAuthChanged();
  }
}

/**
 * Gets the currently signed-in user object from Firebase Auth.
 * @returns {import('firebase/auth').User | null} The current user object or null.
 */
function getCurrentUser() {
  return currentUser;
}

/**
 * Checks if a user is currently signed in.
 * @returns {boolean} True if a user is signed in, false otherwise.
 */
function isUserSignedIn() {
  return !!currentUser;
}

/**
 * Gets the user's ID token for server authentication (if needed).
 * @param {boolean} [forceRefresh=false] - Whether to force a token refresh.
 * @returns {Promise<string|null>} Promise resolving with the ID token, or null if no user. Rejects on error.
 */
function getUserIdToken(forceRefresh = false) {
    if (!currentUser) {
      console.log("Cannot get ID token: No user signed in.");
      return Promise.resolve(null); // Resolve with null instead of rejecting
    }

    return currentUser.getIdToken(forceRefresh)
      .then(idToken => {
          console.log("ID token retrieved successfully.");
          return idToken;
      })
      .catch(error => {
        console.error('Error getting ID token:', error);
        throw error; // Re-throw the error for the caller to handle
      });
}

/**
 * Attempts to reinitialize Firestore connection if it was lost
 * @returns {boolean} True if Firestore is now available, false otherwise
 */
function reinitializeFirestore() {
  console.log("Attempting to reinitialize Firestore connection...");
  
  if (!firebaseApp) {
    console.warn("Cannot reinitialize Firestore: No Firebase app instance");
    return false;
  }
  
  if (firestore) {
    console.log("Firestore is already available, no need to reinitialize");
    // AuthModule still holds its instance, but ScoresModule may have nulled its OWN local
    // instance after a transient leaderboard getDoc/setDoc failure (scores.ts clears it on
    // 'unavailable'/'failed-precondition'). Reattach it (idempotent — same instance) so a
    // caller relying on reinit to restore syncing (the offline-queue drain) isn't stranded
    // by that divergence: without this the early-return leaves ScoresModule detached and a
    // pending offline best stuck across every later reconnect/auth-restore retry (Codex #362).
    if (ScoresModule && typeof ScoresModule.initializeScores === 'function') {
      ScoresModule.initializeScores(firestore, analytics);
    }
    return true;
  }

  try {
    // Initialize Firestore (skip on localhost/file protocol)
    const isTrulyLocal = window.location.protocol === 'file:' ||
                         (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1');
    
    if (!isTrulyLocal && auth) {
      try {
        firestore = getFirestore(firebaseApp);
        console.log("Firestore successfully reinitialized");
        
        // Update ScoresModule with new Firestore instance
        if (ScoresModule && typeof ScoresModule.initializeScores === 'function') {
          ScoresModule.initializeScores(firestore, analytics);
          console.log("ScoresModule updated with reinitialized Firestore");
        }
        
        return true;
      } catch (e) {
        console.error("Failed to reinitialize Firestore:", e);
        firestore = null;
        return false;
      }
    } else {
      console.warn(`Cannot reinitialize Firestore: ${isTrulyLocal ? 'Local environment' : 'Auth failed'}`);
      return false;
    }
  } catch (error) {
    console.error("Error in reinitializeFirestore:", error);
    return false;
  }
}

// --- AuthModule Export ---
const AuthModule = {
  initializeAuth,
  openSignIn,
  getCurrentUser,
  isUserSignedIn,
  getUserIdToken,
  reinitializeFirestore, // Add the new function

  // Delegated methods to ScoresModule (tier optional; omitted => default Blue)
  recordScore: (time: number, tier?: Difficulty) => ScoresModule.recordScore(time, tier),
  saveScore: (time: number, tier?: Difficulty) => ScoresModule.saveScore(time, tier),
  displayLeaderboard: (tier?: Difficulty) => ScoresModule.displayLeaderboard(tier),
  
  // Export utilities for debugging or potential external use
  signOut: () => { // Provide a direct way to sign out if needed
    if (auth) {
      return firebaseSignOut(auth);
    }
    console.warn("Cannot sign out: Auth service not available.");
    return Promise.resolve(); // Resolve immediately if auth isn't available
  },
  getAuthState: () => ({ // Get current auth state synchronously
    user: currentUser,
    isSignedIn: !!currentUser
  }),
  isFirebaseAvailable: () => ({ // Check availability of services
    auth: !!auth,
    firestore: !!firestore,
    analytics: !!analytics
  })
};

// Export as both a module and a global for flexibility
export default AuthModule;
window.AuthModule = AuthModule;

console.log("Auth module (multi-provider popup + guest) successfully loaded and exported");
