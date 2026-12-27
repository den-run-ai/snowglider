// @ts-check
// firebase.mjs — in-memory Firebase (Firestore + Analytics) mock for Node coverage.
//
// The headless score/auth harnesses used to load the module-under-test through a
// `new Function(...)` eval so they could strip the gstatic CDN imports and inject
// mocks. That eval is invisible to c8 (V8 cannot attribute an anonymous eval to
// `src/*.ts`), so none of those assertions counted toward coverage — the Codecov
// numbers came entirely from the browser run.
//
// Instead, this single ES module IS the mock: the resolve hook in
// tests/loaders/firebase-cdn-mock.hooks.mjs redirects the three
// `https://www.gstatic.com/firebasejs/.../firebase-{firestore,analytics,auth}.js`
// specifiers here, so the real `src/scores.ts` / `src/auth.ts` import these
// functions in place of the CDN SDK. The test harness imports the SAME module
// (same resolved file URL ⇒ same instance) to seed data, drive deferred writes,
// and assert recorded calls. Because the module is imported (not eval'd), Node
// type-strips the `.ts` under test and c8 instruments it with correct source-mapped
// line numbers.
//
// The Firestore behavior below is a faithful extraction of the in-memory mock that
// previously lived inline in tests/scores-tests.js (compare-and-write semantics,
// where('>=')/orderBy/limit query support, and the deferred-write hook used to
// model an offline setDoc that flushes on reconnect).

// ---- local type contracts ----
// The real firebase SDK functions this mock stands in for are heavily generic
// (DocumentReference<T>, Query<T>, DocumentSnapshot<T>, UserCredential, …) and the
// mock returns deliberately simplified shapes — so asserting against
// `typeof import('firebase/firestore').getDoc` would fight the mock rather than guard
// it. Instead we pin explicit LOCAL contracts for the in-memory surface: they document
// what scores.ts / auth.ts actually depend on, and a drift in those recorded shapes
// (e.g. a changed `calls.setDoc` entry) now surfaces as a type error here.

/** @typedef {Record<string, any>} DocData */
/** @typedef {DocumentReference} DocRef */
/** @typedef {{ firestore: unknown, collectionName: string, path: string }} CollectionRef */
/** @typedef {{ kind: 'where', field: string, op: string, value: any }} WhereConstraint */
/** @typedef {{ kind: 'orderBy', field: string, direction?: string }} OrderByConstraint */
/** @typedef {{ kind: 'limit', count: number }} LimitConstraint */
/** @typedef {WhereConstraint | OrderByConstraint | LimitConstraint} QueryConstraint */
/** @typedef {{ collectionRef: CollectionRef, constraints: QueryConstraint[] }} Query */
/** A loose stand-in for the firebase Auth `User` — the mock only sets the few fields auth.ts reads. */
/** @typedef {{ uid?: string, email?: string | null, displayName?: string | null, isAnonymous?: boolean, [k: string]: any }} AuthUser */
/** @typedef {{ resolve?: any, reject?: any } | null} PopupResult */

// ---- shared, test-controllable state ----
/** @type {Record<string, Map<string, DocData>>} */
export const db = {
  users: new Map(),
  // The legacy (pre-versioning) Blue board + per-tier siblings. The ACTIVE boards
  // are version-namespaced (leaderboard_v<N>[_tier], src/difficulty.ts) and are
  // created lazily by getCollectionStore, so the mock never needs a hand-maintained
  // registry that drifts on a PHYSICS_VERSION bump.
  leaderboard: new Map(),
  leaderboard_bunny: new Map(),
  leaderboard_black: new Map(),
  leaderboard_expert: new Map()
};

/**
 * Recorded SDK calls. `reinitializeFirestore` is appended by the scores harness (which
 * mocks AuthModule, not the SDK), so it is optional here.
 * @type {{
 *   getDoc: string[],
 *   setDoc: Array<{ path: string, data: DocData, options: any }>,
 *   getDocs: Query[],
 *   logEvent: Array<{ name: string, params: any }>,
 *   getAnalytics: number,
 *   initializeAnalytics: any[],
 *   signInWithPopup: number,
 *   signInWithCredential: number,
 *   authUnsubscribe: number,
 *   signInAnonymously: number,
 *   linkWithPopup: number,
 *   signOut: number,
 *   setPersistence: number,
 *   reinitializeFirestore?: number
 * }}
 */
export const calls = {
  getDoc: [],
  setDoc: [],
  getDocs: [],
  logEvent: [],
  getAnalytics: 0,
  initializeAnalytics: [],
  // firebase-auth.js call counters (used by the auth harness)
  signInWithPopup: 0,
  signInWithCredential: 0,
  authUnsubscribe: 0,
  signInAnonymously: 0,
  linkWithPopup: 0,
  signOut: 0,
  setPersistence: 0
};

// firebase-auth.js control surface, driven by the auth harness.
/** @type {((user: AuthUser | null) => void) | null} */
let authStateCallback = null; // the onAuthStateChanged listener auth.ts registers
/** @type {PopupResult} */
let nextPopupResult = null;   // controls how the next signInWithPopup/signInAnonymously resolves/rejects
let nextSignOutError = null;  // when set, the next signOut() rejects with this (one-shot)
/** @type {PopupResult} */
let nextLinkResult = null;    // controls how the next linkWithPopup resolves/rejects (guest upgrade)

// Sentinels handed back to callers that ask the SDK for the service instances.
export const firestoreInstance = { __firestore: true };
export const analyticsInstance = { __analytics: true };

/** @type {string | null} */
let pendingWritePath = null;
/** @type {{ promise: Promise<unknown>, resolve: (value?: unknown) => void, reject: (reason?: unknown) => void } | null} */
let pendingWrite = null;
/** @type {string | null} */
let pendingReadPath = null;
/** @type {{ promise: Promise<unknown>, resolve: (value?: unknown) => void, reject: (reason?: unknown) => void, metadata: { fromCache?: boolean, hasPendingWrites?: boolean } } | null} */
let pendingRead = null;
/** When set, the next setDoc() to this exact path rejects with the error (one-shot);
 *  nothing is written. Drives write-failure paths like the rules-skew fallback.
 *  @type {{ path: string, error: unknown } | null} */
let nextSetDocError = null;
let timestampCounter = 0;
/** @type {unknown} */
let nextLogEventError = null;
/** @type {unknown} */
let nextGetAuthError = null;

/**
 * @template T
 * @param {T} value
 * @returns {T}
 */
function clone(value) {
  return /** @type {T} */ (cloneValue(value));
}

/** Preserve SDK-reference identity while copying document fields, like Firestore.
 * JSON round-tripping turned references into plain objects and hid boundary bugs.
 * @param {unknown} value
 * @returns {unknown}
 */
function cloneValue(value) {
  if (value instanceof DocumentReference) return value;
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
  }
  return value;
}

/**
 * @param {string} name
 * @returns {Map<string, DocData>}
 */
function getCollectionStore(name) {
  let store = Object.hasOwn(db, name) ? db[name] : undefined;
  if (!store) {
    // Exact legacy / numeric-version names, with known optional tier suffixes.
    // A prefix match hides production failures behind empty mocked boards.
    if (/^leaderboard(?:_v[1-9]\d*)?(?:_(?:bunny|black|expert))?$/.test(name)) {
      store = new Map();
      db[name] = store;
      return store;
    }
    throw new Error(`Unknown collection: ${name}`);
  }
  return store;
}

/** @param {DocRef} ref
 * @param {{ fromCache?: boolean, hasPendingWrites?: boolean }} [metadata]
 */
function makeDocSnap(ref, metadata = {}) {
  const store = getCollectionStore(ref.collectionName);
  const value = store.get(ref.id);
  return {
    id: ref.id,
    exists: () => value !== undefined,
    data: () => clone(value),
    metadata: { fromCache: false, hasPendingWrites: false, ...metadata }
  };
}

/**
 * @param {DocRef} ref
 * @param {DocData} data
 * @param {{ merge?: boolean } | undefined} [options]
 */
function writeDoc(ref, data, options) {
  const store = getCollectionStore(ref.collectionName);
  const existing = store.get(ref.id) || {};
  const next = options && options.merge ? { ...existing, ...clone(data) } : clone(data);
  store.set(ref.id, next);
}

// ---- test control surface ----

/** Clear all in-memory documents, recorded calls, and any armed deferred write. */
export function reset() {
  for (const store of Object.values(db)) store.clear();
  calls.getDoc = [];
  calls.setDoc = [];
  calls.getDocs = [];
  calls.logEvent = [];
  calls.getAnalytics = 0;
  calls.initializeAnalytics = [];
  calls.signInWithPopup = 0;
  calls.signInWithCredential = 0;
  calls.authUnsubscribe = 0;
  calls.signInAnonymously = 0;
  calls.linkWithPopup = 0;
  calls.signOut = 0;
  calls.setPersistence = 0;
  pendingWritePath = null;
  pendingWrite = null;
  pendingReadPath = null;
  pendingRead = null;
  nextSetDocError = null;
  nextLogEventError = null;
  timestampCounter = 0;
  authStateCallback = null;
  nextPopupResult = null;
  nextSignOutError = null;
  nextLinkResult = null;
  authInstance.currentUser = null;
}

/**
 * @param {string} collectionName
 * @param {string} id
 * @param {DocData} value
 */
export function seed(collectionName, id, value) {
  getCollectionStore(collectionName).set(id, clone(value));
}

/**
 * @param {string} collectionName
 * @param {string} id
 */
export function read(collectionName, id) {
  return getCollectionStore(collectionName).get(id);
}

/**
 * Arm a one-shot deferred write for the given document path. The next setDoc to
 * that path will not commit until the returned controller's promise is resolved —
 * modelling a setDoc that stays queued offline and flushes on reconnect.
 * @param {string} path - e.g. 'users/u4'
 */
export function setPendingWrite(path) {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  /** @type {(reason?: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  pendingWritePath = path;
  pendingWrite = { promise, resolve, reject };
  return pendingWrite;
}

/** Hold one getDoc response until the controller settles, including optional SDK
 * snapshot metadata for cached or unacknowledged server results.
 * @param {string} path
 * @param {{ fromCache?: boolean, hasPendingWrites?: boolean }} [metadata]
 */
export function setPendingRead(path, metadata = {}) {
  /** @type {(value?: unknown) => void} */
  let resolve = () => {};
  /** @type {(reason?: unknown) => void} */
  let reject = () => {};
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  pendingReadPath = path;
  pendingRead = { promise, resolve, reject, metadata };
  return pendingRead;
}

// ---- firebase-firestore.js surface ----
/** Minimal SDK constructor contract used by the application's boundary validator. */
export class DocumentReference {
  /**
   * @param {unknown} firestore
   * @param {string} collectionName
   * @param {string} id
   */
  constructor(firestore, collectionName, id) {
    this.firestore = firestore;
    this.collectionName = collectionName;
    this.id = id;
    this.path = `${collectionName}/${id}`;
    this.type = 'document';
  }
}

export function getFirestore() {
  return firestoreInstance;
}

/**
 * @param {unknown} firestore
 * @param {string} collectionName
 * @param {string} id
 * @returns {DocRef}
 */
export function doc(firestore, collectionName, id) {
  return new DocumentReference(firestore, collectionName, id);
}

/**
 * @param {unknown} firestore
 * @param {string} collectionName
 * @returns {CollectionRef}
 */
export function collection(firestore, collectionName) {
  return {
    firestore,
    collectionName,
    path: collectionName
  };
}

/**
 * @param {string} field
 * @param {string} op
 * @param {any} value
 * @returns {WhereConstraint}
 */
export function where(field, op, value) {
  return { kind: 'where', field, op, value };
}

/**
 * @param {string} field
 * @param {string} [direction] - defaults to 'asc', matching the real firestore orderBy.
 * @returns {OrderByConstraint}
 */
export function orderBy(field, direction = 'asc') {
  return { kind: 'orderBy', field, direction };
}

/**
 * @param {CollectionRef} collectionRef
 * @param {QueryConstraint[]} constraints
 * @returns {Query}
 */
export function query(collectionRef, ...constraints) {
  return { collectionRef, constraints };
}

/**
 * @param {number} count
 * @returns {LimitConstraint}
 */
export function limit(count) {
  return { kind: 'limit', count };
}

export function serverTimestamp() {
  timestampCounter++;
  return { __serverTimestamp: timestampCounter };
}

/** @param {DocRef} ref */
export function getDoc(ref) {
  calls.getDoc.push(ref.path);
  if (pendingReadPath === ref.path && pendingRead) {
    const read = pendingRead;
    pendingReadPath = null;
    pendingRead = null;
    return read.promise.then(() => makeDocSnap(ref, read.metadata));
  }
  return Promise.resolve(makeDocSnap(ref));
}

/**
 * @param {DocRef} ref
 * @param {DocData} data
 * @param {{ merge?: boolean }} [options]
 */
export function setDoc(ref, data, options) {
  calls.setDoc.push({ path: ref.path, data: clone(data), options: clone(options) });

  if (nextSetDocError && nextSetDocError.path === ref.path) {
    const { error } = nextSetDocError;
    nextSetDocError = null; // one-shot
    return Promise.reject(error);
  }

  const commit = () => writeDoc(ref, data, options);

  if (pendingWritePath === ref.path && pendingWrite) {
    const write = pendingWrite;
    pendingWritePath = null;
    pendingWrite = null;
    return write.promise.then(() => commit());
  }

  commit();
  return Promise.resolve();
}

/** @param {Query} q */
export function getDocs(q) {
  calls.getDocs.push(q);
  let rows = Array.from(getCollectionStore(q.collectionRef.collectionName).entries())
    .map(([id, data]) => ({ id, data: clone(data) }));

  q.constraints.forEach(constraint => {
    if (constraint.kind === 'where') {
      rows = rows.filter(row => {
        const value = row.data[constraint.field];
        if (constraint.op === '>=') {
          return value >= constraint.value;
        }
        throw new Error(`Unsupported where op: ${constraint.op}`);
      });
    }

    if (constraint.kind === 'orderBy') {
      const direction = constraint.direction === 'desc' ? -1 : 1;
      rows = rows.slice().sort((a, b) => {
        const av = a.data[constraint.field];
        const bv = b.data[constraint.field];
        return av === bv ? 0 : (av < bv ? -1 : 1) * direction;
      });
    }

    if (constraint.kind === 'limit') {
      rows = rows.slice(0, constraint.count);
    }
  });

  return Promise.resolve({
    /** @param {(snap: { id: string, data: () => DocData }) => void} callback */
    forEach: callback => {
      rows.forEach(row => {
        callback({
          id: row.id,
          data: () => clone(row.data)
        });
      });
    }
  });
}

// ---- firebase-analytics.js surface ----
export function getAnalytics() {
  calls.getAnalytics++;
  return analyticsInstance;
}

/** One-shot: the next initializeAnalytics() throws, as the SDK does when
 * Analytics was already started for the app with different settings. */
let nextInitializeAnalyticsError = null;
/** @param {unknown} error */
export function setNextInitializeAnalyticsError(error) { nextInitializeAnalyticsError = error; }

/**
 * @param {unknown} _app
 * @param {any} [options]
 */
export function initializeAnalytics(_app, options) {
  if (nextInitializeAnalyticsError !== null) {
    const error = nextInitializeAnalyticsError;
    nextInitializeAnalyticsError = null;
    throw error;
  }
  calls.initializeAnalytics.push(options);
  return analyticsInstance;
}

/**
 * @param {unknown} _analytics
 * @param {string} name
 * @param {any} [params]
 */
export function logEvent(_analytics, name, params) {
  if (nextLogEventError !== null) {
    const error = nextLogEventError;
    nextLogEventError = null;
    throw error;
  }
  calls.logEvent.push({ name, params });
}

// ---- firebase-performance.js surface ----
/** @type {{loads: number, failInitialization: boolean, failRecord: boolean, traces: Array<{name: string, start: number, duration: number, options: any}>}} */
export const performanceCalls = { loads: 0, failInitialization: false, failRecord: false, traces: [] };
/** @param {unknown} _app @param {{instrumentationEnabled: boolean, dataCollectionEnabled: boolean}} options */
export function initializePerformance(_app, options) {
  if (options.instrumentationEnabled !== false || options.dataCollectionEnabled !== true) {
    throw new Error('Only explicit custom traces are permitted');
  }
  if (performanceCalls.failInitialization) throw new Error('Unavailable');
  performanceCalls.loads++;
  return performanceCalls;
}

/** @param {unknown} _perf @param {string} name */
export function trace(_perf, name) {
  return {
    /** @param {number} start @param {number} duration @param {unknown} options */
    record(start, duration, options) {
      if (performanceCalls.failRecord) throw new Error('Trace rejected');
      performanceCalls.traces.push({ name, start, duration, options });
    },
  };
}

// ---- firebase-app.js surface ----
const appInstance = { __app: true };

export function initializeApp() {
  return appInstance;
}

// ---- firebase-auth.js surface ----
/** @type {{ __isAuth: boolean, currentUser: AuthUser | null }} */
const authInstance = { __isAuth: true, currentUser: null };

export function getAuth() {
  if (nextGetAuthError !== null) {
    const error = nextGetAuthError;
    nextGetAuthError = null;
    throw error;
  }
  return authInstance;
}

export class GoogleAuthProvider {
  /** @param {{ credential?: unknown }} error */
  static credentialFromError(error) { return error.credential || null; }
  constructor() {
    /** @type {string[]} */
    this.scopes = [];
    /** @type {Record<string, string>} */
    this.params = {};
  }
  /** @param {string} scope */
  addScope(scope) {
    this.scopes.push(scope);
  }
  /** @param {Record<string, string>} params */
  setCustomParameters(params) {
    this.params = params;
  }
}

// GitHub provider — same shape as Google (no-arg constructor).
export class GithubAuthProvider {
  /** @param {{ credential?: unknown }} error */
  static credentialFromError(error) { return error.credential || null; }
  constructor() {
    this.providerId = 'github.com';
    /** @type {string[]} */
    this.scopes = [];
    /** @type {Record<string, string>} */
    this.params = {};
  }
  /** @param {string} scope */
  addScope(scope) {
    this.scopes.push(scope);
  }
  /** @param {Record<string, string>} params */
  setCustomParameters(params) {
    this.params = params;
  }
}

// Generic OAuth provider — Apple uses new OAuthProvider('apple.com').
export class OAuthProvider {
  /** @param {{ credential?: unknown }} error */
  static credentialFromError(error) { return error.credential || null; }
  /** @param {string} providerId */
  constructor(providerId) {
    this.providerId = providerId;
    /** @type {string[]} */
    this.scopes = [];
    /** @type {Record<string, string>} */
    this.params = {};
  }
  /** @param {string} scope */
  addScope(scope) {
    this.scopes.push(scope);
  }
  /** @param {Record<string, string>} params */
  setCustomParameters(params) {
    this.params = params;
  }
}

// Reuses the token returned from a failed anonymous link without opening a popup.
export function signInWithCredential() {
  calls.signInWithCredential++;
  if (nextPopupResult && 'reject' in nextPopupResult) return Promise.reject(nextPopupResult.reject);
  return Promise.resolve(nextPopupResult ? nextPopupResult.resolve : { user: { uid: 'existing-1' } });
}

export function signInWithPopup() {
  calls.signInWithPopup++;
  if (nextPopupResult && 'reject' in nextPopupResult) {
    return Promise.reject(nextPopupResult.reject);
  }
  return Promise.resolve(nextPopupResult ? nextPopupResult.resolve : { user: { email: 'x@y.z' } });
}

// Anonymous "play as guest". Shares nextPopupResult for error injection; the
// default resolves to a fresh anonymous user (isAnonymous: true, no email).
export function signInAnonymously() {
  calls.signInAnonymously++;
  if (nextPopupResult && 'reject' in nextPopupResult) {
    return Promise.reject(nextPopupResult.reject);
  }
  return Promise.resolve(
    nextPopupResult && nextPopupResult.resolve
      ? nextPopupResult.resolve
      : { user: { uid: 'anon-1', isAnonymous: true, email: null, displayName: null } }
  );
}

// Upgrade a guest in place. Driven by setNextLinkResult so the harness can model
// both a clean link and the credential-already-in-use fallback to signInWithPopup.
/**
 * @param {AuthUser} user
 * @param {unknown} _provider
 */
export function linkWithPopup(user, _provider) {
  calls.linkWithPopup++;
  if (nextLinkResult && 'reject' in nextLinkResult) {
    return Promise.reject(nextLinkResult.reject);
  }
  return Promise.resolve(
    nextLinkResult
      ? nextLinkResult.resolve
      : { user: { ...user, isAnonymous: false, email: 'upgraded@glider.ai', displayName: 'Upgraded' } }
  );
}

// auth.ts imports this as `signOut as firebaseSignOut`.
export function signOut() {
  calls.signOut++;
  if (nextSignOutError) {
    const err = nextSignOutError;
    nextSignOutError = null; // one-shot
    return Promise.reject(err);
  }
  return Promise.resolve();
}

/**
 * @param {unknown} _auth
 * @param {(user: AuthUser | null) => void} callback
 */
export function onAuthStateChanged(_auth, callback) {
  authStateCallback = callback;
  return () => {
    calls.authUnsubscribe++;
    if (authStateCallback === callback) authStateCallback = null;
  };
}

export function setPersistence() {
  calls.setPersistence++;
  return Promise.resolve();
}

export const browserLocalPersistence = { __persistence: 'local' };

// ---- auth test control surface ----

/**
 * Set how the next signInWithPopup()/signInAnonymously() resolves: { resolve } or { reject }.
 * @param {PopupResult} result
 */
export function setNextPopupResult(result) {
  nextPopupResult = result;
}

/**
 * Set how the next linkWithPopup() (guest upgrade) resolves: { resolve } or { reject }.
 * @param {PopupResult} result
 */
export function setNextLinkResult(result) {
  nextLinkResult = result;
}

/**
 * Make the next signOut() reject with the given error (one-shot), so the logout
 * failure path (alert + button re-enable) can be exercised.
 * @param {unknown} error
 */
export function setNextSignOutError(error) {
  nextSignOutError = error;
}

/**
 * Make the next setDoc() to `path` reject with `error` (one-shot; nothing written),
 * so write-failure paths — e.g. the leaderboard displayName rules-skew retry — can
 * be exercised.
 * @param {string} path
 * @param {unknown} error
 */
export function setNextSetDocError(path, error) {
  nextSetDocError = { path, error };
}

/**
 * Seed auth.currentUser so the guest-upgrade branch (isAnonymous) can be driven.
 * @param {AuthUser | null} user
 */
export function setAuthCurrentUser(user) {
  authInstance.currentUser = user;
}

/** The onAuthStateChanged listener auth.ts registered (null until initializeAuth). */
export function getAuthStateCallback() {
  return authStateCallback;
}

/**
 * Drive an auth state transition through the captured listener.
 * @param {AuthUser | null} user
 */
export function emitAuthState(user) {
  if (authStateCallback) {
    authStateCallback(user);
  }
}

/** Fail the next analytics call synchronously, as an unavailable SDK can.
 * @param {unknown} error
 */
export function setNextLogEventError(error) {
  nextLogEventError = error;
}

/** @param {unknown} error */
export function setNextGetAuthError(error) { nextGetAuthError = error; }
