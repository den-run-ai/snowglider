// descent.ts - The long-descent plan: "a mountain you travel down".
//
// Pure numbers. No THREE, no DOM and no import from the terrain, course or
// scenery graph, so the whole plan runs headlessly (tests/descent-tests.js).
//
// Today's run is one stretch: 180 m of forest from the start gate to the finish
// arch. The programme is five stretches, from the top: a windy summit ridge, a
// steep chute where the avalanche slab breaks loose, the forest, rolling meadows
// with a creek, and a run-out between cabins to a finish on the frozen lake.
// This stage builds the three stretches BELOW the forest and keeps the start
// where it is. The two stretches above the start are listed as unbuilt.
//
// The canonical world is not edited. Its height field, its 300 x 400 sheet and
// its obstacle placement stay exactly as they are; the lower mountain is a second
// sheet that starts at the canonical sheet's bottom edge (z = -200) and exists
// only while a descent is active. With no active descent every reader falls back
// to the canonical constants, so ranked runs, Daily Mountain and shared links
// are untouched. See docs/LONG_DESCENT.md.

/** The descents a URL can ask for. Only the long preview exists. */
export type DescentId = 'long';

/** URL parameter that opts into a descent: `?descent=long`. */
export const DESCENT_PARAM = 'descent';

export type StretchId = 'summit-ridge' | 'chute' | 'forest' | 'meadows' | 'runout' | 'lake';

/** One stretch of the mountain, listed from the top. */
export interface DescentStretch {
  id: StretchId;
  label: string;
  /** Whether the ground for this stretch exists in this stage. */
  built: boolean;
  /** Metres of fall-line travel. For an unbuilt stretch this is the planned length. */
  length: number;
  /** Uphill and downhill ends. Null until the stretch is built. */
  zTop: number | null;
  zBottom: number | null;
  /** Whether an avalanche may START here. A running slide may follow the rider out. */
  slides: boolean;
}

/** A gate the rider passes: a checkpoint, or the finish as the last one. */
export interface DescentGate {
  z: number;
  /** Half the opening between the two poles. */
  halfWidth: number;
  stretch: StretchId;
}

/** A solid circle in the x/z plane that ends the run on contact. */
export interface DescentCollider {
  x: number;
  z: number;
  radius: number;
  /** Height above the ground that a jump would have to clear. */
  height: number;
  kind: 'cabin';
}

/** A cabin beside the run-out. `yaw` turns the ridge line away from +z. */
export interface DescentCabin {
  x: number;
  z: number;
  width: number;
  depth: number;
  height: number;
  yaw: number;
}

export interface DescentTree {
  x: number;
  z: number;
  scale: number;
}

export interface DescentRock {
  x: number;
  z: number;
  size: number;
}

/** How the creek crosses the meadows. Levels without a jump get the swale. */
export type CreekStyle = 'swale' | 'dip' | 'gully';

/** The four levels, as src/difficulty.ts names them. Repeated so the plan needs no import. */
export type DescentLevel = 'bunny' | 'blue' | 'black' | 'expert';

/**
 * How demanding the added ground is on one level. The forest keeps its trees
 * within a metre or two of the line; below it the mountain is open, so the
 * lower course places its own hazards beside the line, scaled by level. No
 * new rule or control is involved: boulders, the creek and the cabins are the
 * hazards the preview always had.
 */
export interface LowerCourse {
  creek: CreekStyle;
  /** Sideways reach of the meadow line's two swings, metres. */
  meander: number;
  /** Boulder gardens: bands of boulders across the meadows, each with gaps to thread. */
  gardens: number;
  /** Boulders on each side of the line in one garden. */
  gardenRocks: number;
  /** Centre-to-centre distance between neighbouring boulders of a garden, metres. */
  gardenGap: number;
  /** Free snow between the line and the edge of the nearest boulder, metres. */
  room: number;
  /** Single boulders scattered between the gardens. */
  strays: number;
  /** Free snow between the line and the nearest cabin, metres. */
  street: number;
}

interface CreekShape {
  /** Depth of the channel below the surrounding slope. */
  depth: number;
  /** Fall-line width of the uphill bank and of the downhill bank. */
  nearBank: number;
  farBank: number;
}

/** The regular grid of the added sheet. Columns line up with the canonical sheet. */
export interface DescentSheet {
  x0: number;
  zTop: number;
  step: number;
  /** Vertices per axis. Row 0 lies on the seam; rows run downhill (-z). */
  nx: number;
  nz: number;
}

export interface DescentPlan {
  id: DescentId;
  label: string;
  /** The rider starts here. A stage that adds ground above moves this, not its readers. */
  startZ: number;
  finishZ: number;
  courseLength: number;
  /** Checkpoint gates in the order they are passed. The finish is not in this list. */
  checkpoints: readonly DescentGate[];
  finish: DescentGate;
  stretches: readonly DescentStretch[];
  sheet: DescentSheet;
  /** The lake surface. The added sheet dips below it inside the finish bay. */
  iceY: number;
  /** The level this plan was built for, and what its lower course asks of the rider. */
  level: DescentLevel;
  course: LowerCourse;
  /** The same value as `course.creek`. */
  creek: CreekStyle;
  cabins: readonly DescentCabin[];
  colliders: readonly DescentCollider[];
}

// --- Fixed geometry -------------------------------------------------------

/** Today's start and finish. The plan repeats them so it needs no course import;
 *  tests/descent-tests.js checks they still match the shipped course. */
export const CANONICAL_START_Z = -15;
export const CANONICAL_FINISH_Z = -195;

/** Bottom edge of the canonical sheet. The added sheet's first row lies on it. */
export const SEAM_Z = -200;
/** Over this distance below the seam the canonical field fades into the design. */
export const SEAM_BLEND = 40;
/** Large-scale height of the canonical field on the seam: 40*exp(-5) + (-170)*0.12. */
export const SEAM_BASE_Y = -20.13;

/** Level of the scenery's frozen lake and of the valley floor under it. They repeat
 *  src/scenery/valley-backdrop.ts; a test holds the two files together. */
export const LAKE_ICE_Y = -36.55;
export const VALLEY_FLOOR_Y = -37;

const MEADOWS_BOTTOM_Z = -300;
/** Where the lane meets the ice. The shore bank is cut so the surface crosses
 *  the ice level here. */
const SHORE_Z = -342;
const FINISH_Z = -355;

/** The meadows fall at this grade: a little under the forest's 0.12 so the bank
 *  top stands above the ice. */
const MEADOW_SLOPE = 0.1127;
/** Distance below the seam where the meadow slope ends at the top of the shore bank. */
const BANK_TOP_D = 139;
/** Height the cut removes inside the bay, and where it starts and how far it runs. */
const BAY_CUT = 1.45;
const BAY_CUT_TOP_Z = -337;
const BAY_CUT_RUN = 9;
/** The bay is fully open within this distance of x = 0 and closed beyond the second. */
const BAY_INNER = 36;
const BAY_OUTER = 46;

const CREEK_Z = -262;
const CREEK_SHAPES: Record<CreekStyle, CreekShape> = {
  // A swale never runs uphill: a rider who is not tucking still rolls through.
  swale: { depth: 0.35, nearBank: 4, farBank: 8 },
  // A bank to drop off or hop, and a bed that rejoins the slope without a climb.
  dip: { depth: 0.5, nearBank: 3, farBank: 9 },
  // A steep bank to hop from. The far side rejoins the slope without a climb,
  // so a rider who lands slowly in the bed still rolls on and is never trapped.
  gully: { depth: 1.1, nearBank: 3, farBank: 20 },
};

/** The rider can reach |x| <= 120 and never passes the finish. Inside this box the
 *  added sheet goes under the lake ice only in the finish bay. */
export const REACH_HALF_WIDTH = 124;
const REACH_BOTTOM_Z = FINISH_Z - 6;

const SHEET: DescentSheet = { x0: -150, zTop: SEAM_Z, step: 2, nx: 151, nz: 91 };

/**
 * The lower course per level. The forest above is dense in every direction, so
 * its trees have to be threaded; a few boulders on open meadow can simply be
 * skied round. The meadows therefore carry boulder gardens: bands across the
 * fall line whose gaps the rider picks between, as between trees. The gap on
 * the line is always the widest, and it leaves more room than the forest's
 * tightest spot (0.6 m, docs/LONG_DESCENT.md) because open ground is skied
 * faster. Every value tightens from Bunny to Expert.
 */
const LOWER_COURSES: Record<DescentLevel, LowerCourse> = {
  bunny: { creek: 'swale', meander: 6, gardens: 1, gardenRocks: 3, gardenGap: 12, room: 5, strays: 4, street: 10 },
  blue: { creek: 'dip', meander: 8, gardens: 2, gardenRocks: 4, gardenGap: 10, room: 3.5, strays: 5, street: 7.5 },
  black: { creek: 'gully', meander: 11, gardens: 3, gardenRocks: 4, gardenGap: 9, room: 3, strays: 6, street: 6 },
  expert: { creek: 'gully', meander: 12, gardens: 3, gardenRocks: 5, gardenGap: 8, room: 2.5, strays: 6, street: 5 },
};

/** Fall-line centres of the gardens, by how many a level has. The creek's approach
 *  and landing (z = -250 to -283 for the widest channel) lie between them. */
const GARDEN_Z: Record<number, readonly number[]> = { 1: [-230], 2: [-224, -289], 3: [-218, -240, -289] };
/** A garden's boulders stand within this distance up or down the slope of its centre. */
const GARDEN_HALF_DEPTH = 5;

/** What the lower course asks of the rider on `level`. */
export function lowerCourseFor(level: DescentLevel): LowerCourse {
  return LOWER_COURSES[level];
}

/** The cabins of the widest street. A narrower street moves each of them toward the line. */
const CABINS: readonly DescentCabin[] = [
  { x: -18.5, z: -306, width: 7, depth: 5.5, height: 3.1, yaw: 0.16 },
  { x: 19.5, z: -309, width: 6.5, depth: 5.5, height: 3.3, yaw: -0.22 },
  { x: -21.5, z: -321, width: 7.5, depth: 5.5, height: 3.4, yaw: -0.1 },
  { x: 18, z: -323, width: 7, depth: 5, height: 3, yaw: 0.2 },
  { x: -18, z: -335, width: 6.5, depth: 5.5, height: 3.2, yaw: 0.28 },
  { x: 21.5, z: -336, width: 7, depth: 5.5, height: 3.5, yaw: -0.14 },
];

// --- Small helpers --------------------------------------------------------

/** Smootherstep clamped to [0, 1]: zero slope and curvature at both ends. */
export function smootherstep01(t: number): number {
  if (!(t > 0)) return 0;
  if (t >= 1) return 1;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function next(): number {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Flag and ranking decision --------------------------------------------

/**
 * Read `?descent=` from a query string. Fails closed: the parameter must appear
 * exactly once and name a known descent, otherwise the canonical course is used.
 */
export function parseDescentParam(search: string): DescentId | null {
  const values = new URLSearchParams(search).getAll(DESCENT_PARAM);
  return values.length === 1 && values[0] === 'long' ? 'long' : null;
}

export interface DescentRunContext {
  /** The URL selects a Daily Mountain (valid or not). */
  daily: boolean;
  /** The URL is a friend's shared-run invitation. */
  invitation: boolean;
  /** The page runs an in-page `?test=` suite, which assumes the canonical course. */
  testMode: boolean;
}

/**
 * Decide which descent a run uses and whether it can be ranked. Daily Mountain,
 * shared invitations and the in-page suites always get the canonical course. Any
 * run on a descent is a practice run: it is a different course from the one the
 * ranked boards, personal bests and Daily records describe.
 */
export function resolveDescentRun(search: string, context: DescentRunContext): { descent: DescentId | null; practice: boolean } {
  if (context.daily || context.invitation || context.testMode) return { descent: null, practice: false };
  const descent = parseDescentParam(search);
  return { descent, practice: descent !== null };
}

// --- The plan -------------------------------------------------------------

function buildStretches(): DescentStretch[] {
  return [
    { id: 'summit-ridge', label: 'Summit ridge', built: false, length: 120, zTop: null, zBottom: null, slides: false },
    { id: 'chute', label: 'Chute', built: false, length: 100, zTop: null, zBottom: null, slides: true },
    { id: 'forest', label: 'Forest', built: true, length: CANONICAL_START_Z - SEAM_Z, zTop: CANONICAL_START_Z, zBottom: SEAM_Z, slides: true },
    { id: 'meadows', label: 'Meadows', built: true, length: SEAM_Z - MEADOWS_BOTTOM_Z, zTop: SEAM_Z, zBottom: MEADOWS_BOTTOM_Z, slides: false },
    { id: 'runout', label: 'Run-out', built: true, length: MEADOWS_BOTTOM_Z - SHORE_Z, zTop: MEADOWS_BOTTOM_Z, zBottom: SHORE_Z, slides: false },
    { id: 'lake', label: 'Frozen lake', built: true, length: SHORE_Z - FINISH_Z, zTop: SHORE_Z, zBottom: FINISH_Z, slides: false },
  ];
}

/** The widest cell of a cabin's collider grid along its long wall. */
const CABIN_CELL = 2.6;
const CABIN_ROWS = 2;

function cabinColliders(cabins: readonly DescentCabin[]): DescentCollider[] {
  const out: DescentCollider[] = [];
  for (const cabin of cabins) {
    // A grid of circles, two rows deep, each drawn around one cell of the
    // footprint. Every wall and corner is inside a circle, no circle stands
    // more than the eaves (about 0.7 m) outside a wall, and none reaches the lane.
    const columns = Math.max(1, Math.ceil(cabin.width / CABIN_CELL));
    const hx = cabin.width / (2 * columns), hz = cabin.depth / (2 * CABIN_ROWS);
    const radius = Math.hypot(hx, hz) + 0.05;
    const cos = Math.cos(cabin.yaw), sin = Math.sin(cabin.yaw);
    for (let column = 0; column < columns; column++) {
      for (let row = 0; row < CABIN_ROWS; row++) {
        const lx = -cabin.width / 2 + hx * (2 * column + 1);
        const lz = -cabin.depth / 2 + hz * (2 * row + 1);
        // The turn the cabin's walls are built with: a rotation about y by yaw.
        out.push({
          x: cabin.x + lx * cos + lz * sin, z: cabin.z - lx * sin + lz * cos,
          radius, height: cabin.height + 3, kind: 'cabin',
        });
      }
    }
  }
  return out;
}

/** Free snow between the line (x = 0 through the run-out) and the nearest cabin circle. */
function streetRoom(colliders: readonly DescentCollider[]): number {
  return Math.min(...colliders.map(collider => Math.abs(collider.x) - collider.radius));
}

/** The cabins of a street that leaves `street` metres of free snow beside the line. */
function cabinsForStreet(street: number): DescentCabin[] {
  const shift = streetRoom(cabinColliders(CABINS)) - street;
  return CABINS.map(cabin => ({ ...cabin, x: cabin.x - Math.sign(cabin.x) * shift }));
}

/**
 * Build the long descent for one level. The plan is the same for every world
 * seed; only the seeded obstacles (see {@link descentObstacles}) differ between
 * worlds. `creek` overrides the level's own creek, for tests of one shape.
 */
export function createLongDescent(options: { level?: DescentLevel; creek?: CreekStyle } = {}): DescentPlan {
  const gate = (z: number, halfWidth: number, stretch: StretchId): DescentGate => ({ z, halfWidth, stretch });
  const level = options.level ?? 'blue';
  const course: LowerCourse = { ...LOWER_COURSES[level], creek: options.creek ?? LOWER_COURSES[level].creek };
  const cabins = cabinsForStreet(course.street);
  return {
    id: 'long',
    label: 'Long descent preview',
    startZ: CANONICAL_START_Z,
    finishZ: FINISH_Z,
    courseLength: CANONICAL_START_Z - FINISH_Z,
    checkpoints: [
      gate(-60, 9, 'forest'), gate(-105, 9, 'forest'), gate(-150, 9, 'forest'),
      // The old finish line is the gate out of the trees.
      gate(CANONICAL_FINISH_Z, 11, 'forest'),
      // One more where the meadows end and the street begins, above the first
      // cabin whatever the street's width. The open meadows have none: every gate
      // costs nine draw calls and a banner texture.
      gate(MEADOWS_BOTTOM_Z, 11, 'meadows'),
    ],
    finish: gate(FINISH_Z, 14, 'lake'),
    stretches: buildStretches(),
    sheet: SHEET,
    iceY: LAKE_ICE_Y,
    level,
    course,
    creek: course.creek,
    cabins,
    colliders: cabinColliders(cabins),
  };
}

let activeDescent: DescentPlan | null = null;

/** Select the descent every consumer reads, or null for the canonical course. */
export function setActiveDescent(plan: DescentPlan | null): void {
  activeDescent = plan;
}

/** The active descent, or null on the canonical course. */
export function getActiveDescent(): DescentPlan | null {
  return activeDescent;
}

/** The finish line the run ends on: the plan's, or the canonical one passed in. */
export function activeFinishZ(canonical: number): number {
  return activeDescent ? activeDescent.finishZ : canonical;
}

/** The built stretch that contains `z`, clamped to the first and last built ones. */
export function stretchAt(plan: DescentPlan, z: number): DescentStretch {
  const built = plan.stretches.filter(stretch => stretch.built);
  for (const stretch of built) {
    if (z > (stretch.zBottom as number)) return stretch;
  }
  return built[built.length - 1]!;
}

// --- Lane -----------------------------------------------------------------

const MEANDER_TOP_Z = -205;

/**
 * Centre of the run at depth `z`. The forest keeps its own line (straight, or the
 * winding corridor), which is pinned to x = 0 at the old finish. The meadows swing
 * once each way and return to x = 0 before the cabins. How far they swing is the
 * level's (`course.meander`); `plan` defaults to the active descent.
 */
export function descentLaneX(
  z: number, forestLane: (z: number) => number, plan: DescentPlan | null = activeDescent,
): number {
  if (z >= MEANDER_TOP_Z) return forestLane(z);
  if (z <= MEADOWS_BOTTOM_Z) return 0;
  const reach = plan ? plan.course.meander : LOWER_COURSES.blue.meander;
  const t = (MEANDER_TOP_Z - z) / (MEANDER_TOP_Z - MEADOWS_BOTTOM_Z);
  return reach * Math.sin(2 * Math.PI * t) * Math.sin(Math.PI * t);
}

/** `descentLaneX` below the forest, where no forest line is needed. */
function meadowLaneX(plan: DescentPlan, z: number): number {
  return descentLaneX(Math.min(z, MEANDER_TOP_Z), () => 0, plan);
}

// --- Height of the added ground -------------------------------------------

function creekCentreZ(x: number): number {
  return CREEK_Z + 5 * Math.sin(x / 21 + 0.8);
}

/** How far into the creek bed (x, z) lies: 0 on the open slope, 1 on the bed. */
export function creekBedAmount(plan: DescentPlan, x: number, z: number): number {
  const shape = CREEK_SHAPES[plan.creek];
  const s = creekCentreZ(x) - z; // positive once the rider has passed the bed
  const profile = s < 0 ? smootherstep01((s + shape.nearBank) / shape.nearBank) : 1 - smootherstep01(s / shape.farBank);
  return profile * (1 - smootherstep01((Math.abs(x) - 90) / 25));
}

/** How much frozen stream shows at (x, z): 1 on the bed's centre line, 0 on the banks. */
export function creekIceAmount(x: number, z: number): number {
  const off = Math.abs(creekCentreZ(x) - z + 0.6);
  return (1 - smootherstep01((off - 0.9) / 1.4)) * (1 - smootherstep01((Math.abs(x) - 90) / 25));
}

/** Depth of the creek channel below the slope at (x, z). */
export function creekDip(plan: DescentPlan, x: number, z: number): number {
  return CREEK_SHAPES[plan.creek].depth * creekBedAmount(plan, x, z);
}

/** How far the finish bay is cut below the bank at (x, z). */
function bayCut(x: number, z: number): number {
  const ax = Math.abs(x);
  const open = 1 - smootherstep01((ax - BAY_INNER) / (BAY_OUTER - BAY_INNER));
  if (open <= 0) return 0;
  // The head of the bay is rounded: the shore lies further out beside the lane.
  const head = BAY_CUT_TOP_Z - 7 * (ax / 40) * (ax / 40);
  return BAY_CUT * open * smootherstep01((head - z) / BAY_CUT_RUN);
}

/**
 * The designed surface below the seam, before it is blended with the canonical
 * field. One formula for the mesh and for gameplay: both read the grid that
 * samples it (see {@link lowerGroundHeight}).
 */
export function lowerDesignHeight(plan: DescentPlan, x: number, z: number): number {
  const d = SEAM_Z - z;
  const lane = meadowLaneX(plan, z);
  const off = (x - lane) / 55;
  // A broad, shallow dish keeps the fall line gathering toward the lane.
  const dish = 2.2 * (1 - 1 / (1 + off * off));
  // Rollers and hummocks fade out beside the creek, so the channel's own shape
  // decides whether the bed runs uphill.
  const past = creekCentreZ(x) - z;
  const calm = past < 0 ? smootherstep01((-past - 6) / 12) : smootherstep01((past - 22) / 10);
  const meadow = smootherstep01(d / 35) * (1 - smootherstep01((d - 100) / 30)) * calm;
  const rollers = meadow *
    (0.36 * Math.sin(2 * Math.PI * d / 36 + 0.35 * Math.sin(x / 31)) + 0.2 * Math.sin(x / 19 + d / 27));
  // Away from the line the meadows roll in low hummocks. The line itself stays smooth.
  const hummocks = meadow * 0.9 * smootherstep01((Math.abs(x - lane) - 10) / 30) *
    Math.sin(x / 13 + 0.7 * Math.sin(d / 17)) * Math.cos(d / 15 + 0.4);
  const core = SEAM_BASE_Y - MEADOW_SLOPE * Math.min(d, BANK_TOP_D) + dish + rollers + hummocks -
    creekDip(plan, x, z) - bayCut(x, z);
  return core + (VALLEY_FLOOR_Y - 2 - core) * apronEdge(x, z);
}

/**
 * Where the added ground ends: 0 on the apron, 1 where the sheet is buried under
 * the valley floor. The apron narrows toward the lake like a fan instead of ending
 * on the sheet's straight edges. The east side falls to the open valley floor
 * beside the lake; the west side and the bottom run out under the lake ice, beyond
 * anything the rider can reach.
 */
function apronEdge(x: number, z: number): number {
  const d = SEAM_Z - z;
  const fade = smootherstep01((d - 5) / 50);
  const east = 150 - 52 * smootherstep01((d - 15) / 75) + 6 * Math.sin(z / 23);
  const west = REACH_HALF_WIDTH + 8 + 5 * Math.sin(z / 29 + 1.3);
  const side = x >= 0 ? smootherstep01((x - east) / 50) : smootherstep01((-x - west) / 18);
  const bottom = smootherstep01((REACH_BOTTOM_Z - 5 - 4 * (1 + Math.sin(x / 19)) - z) / 8);
  return Math.max(side * fade, bottom);
}

/** Weight of the design at `z`: 0 on the seam, 1 from SEAM_BLEND below it. */
export function seamBlend(z: number): number {
  return smootherstep01((SEAM_Z - z) / SEAM_BLEND);
}

/**
 * Height of the added ground at (x, z). `canonical` is the canonical field's own
 * value there (its formula continues below the sheet). On the seam the result IS
 * the canonical value, and the blend weight has zero slope there, so the join is
 * continuous in height and in slope. Corridor walls fade out with the blend.
 */
export function lowerGroundHeight(plan: DescentPlan, x: number, z: number, canonical: number): number {
  const w = seamBlend(z);
  if (w <= 0) return canonical;
  return canonical + (lowerDesignHeight(plan, x, z) - canonical) * w;
}

/**
 * Half-width of the band beside the lane in which an added tree is drawn at full
 * detail. The canonical forest uses 32 m; the added ground is open, the line is
 * clear for 7 m, and a narrower band keeps the start view's triangle count down.
 */
export const DESCENT_TREE_DETAIL_BAND = 16;

/** Lake ice is slick for a slow rider: the least the kernel's ground friction is scaled by. */
export const ICE_FRICTION_SCALE = 0.1;

/**
 * Scale for the kernel's ground friction on the lake ice. A slow rider glides, so
 * nobody stalls on the flat a few metres short of the line. At cruising speed the
 * ice drags like snow, so a tucking rider's push is not left unopposed.
 */
export function iceFrictionScale(speed: number): number {
  return ICE_FRICTION_SCALE + (1 - ICE_FRICTION_SCALE) * smootherstep01((speed - 2) / 4);
}

/** The slowest a rider on the lake ice travels toward the finish, in m/s. */
export const ICE_GLIDE_SPEED = 1.5;

/**
 * The down-course velocity (z component; the finish lies toward -z) of a rider on
 * the lake ice, given the value left by this step's brake and drag. The ice never
 * holds a rider: whatever they do, they keep at least a slow glide toward the
 * line. Braking on the lake slows a run, and it can no longer strand it a few
 * metres short of the finish. A rider already moving faster is left untouched.
 */
export function iceGlideVelocityZ(velocityZ: number): number {
  return velocityZ < -ICE_GLIDE_SPEED ? velocityZ : -ICE_GLIDE_SPEED;
}

/**
 * Whether a rider at (x, z) standing at `surfaceY` is on the lake ice. The kernel
 * asks this once per ground step, and only while a descent is active.
 */
export function onLakeIce(plan: DescentPlan, x: number, z: number, surfaceY: number): boolean {
  return inFinishBay(x, z) && surfaceY <= plan.iceY + 1e-6;
}

/** Whether (x, z) lies in the box around the finish bay, where the lake ice is the floor. */
export function inFinishBay(x: number, z: number): boolean {
  return Math.abs(x) <= BAY_OUTER + 2 && z <= BAY_CUT_TOP_Z + 2;
}

/**
 * The surface the rider stands on at (x, z), given the added sheet's height there:
 * the sheet, or what shows where the sheet is buried. That is the lake ice in the
 * finish bay and the valley floor beside the apron.
 */
export function descentSurfaceHeight(plan: DescentPlan, sheetHeight: number, x: number, z: number): number {
  const level = inFinishBay(x, z) ? plan.iceY : VALLEY_FLOOR_Y;
  return sheetHeight > level ? sheetHeight : level;
}

// --- Avalanche ------------------------------------------------------------

/** A slide the rider has left this far behind, below the last slide stretch, is over. */
export const SLIDE_RETIRE_GAP = 45;
const SLIDE_RETIRE_MARGIN = 25;

/** Whether a new slide may break loose while the rider is at `z`. */
export function canStartSlide(plan: DescentPlan, z: number): boolean {
  return stretchAt(plan, z).slides;
}

/**
 * Whether a running slide should end. On the canonical course a slide lasts to
 * the finish. On a long descent it follows the rider out of the forest and then
 * runs out in the meadows: it ends once the rider is clear below the last slide
 * stretch and `closestDistance` (metres to the nearest boulder) has opened far
 * enough. No slide reaches the cabins: at the bottom of the meadows it ends
 * whatever the gap.
 */
export function shouldRetireSlide(plan: DescentPlan, z: number, closestDistance: number): boolean {
  let lowest = Infinity;
  for (const stretch of plan.stretches) {
    if (stretch.built && stretch.slides) lowest = Math.min(lowest, stretch.zBottom as number);
  }
  if (!(z < lowest - SLIDE_RETIRE_MARGIN)) return false;
  if (z < MEADOWS_BOTTOM_Z) return true;
  if (!(closestDistance >= 0)) return false; // NaN or negative: keep the slide
  return closestDistance > SLIDE_RETIRE_GAP;
}

// --- Seeded obstacles -----------------------------------------------------

/** Trees keep this far from the lane centre: in the last of the forest, and in the meadows. */
const FOREST_LANE_CLEAR = 5;
const MEADOW_LANE_CLEAR = 7;
/** Stray boulders keep this much further from the line than a garden's own. */
const STRAY_EXTRA_ROOM = 3;
/** Boulders stand between these depths, and stay this far above and below the creek. */
const BOULDER_TOP_Z = -208;
const BOULDER_BOTTOM_Z = -296;
const CREEK_APPROACH = 6;
const CREEK_LANDING = 4;

/**
 * Trees are drawn in 80 m forest chunks (forest-chunks.ts), and every new chunk
 * costs draw calls for each tree part in both the colour and the shadow pass.
 * The canonical forest's lowest chunk row ends at z = -240 and its two centre
 * cells (|x| < 80) hold trees on every level, so the added trees stay inside
 * them: the forest thins out in chunks that already exist, and the meadows
 * below are open snow with boulders.
 */
export const TREE_BOTTOM_Z = -240;
export const TREE_HALF_WIDTH = 78;

function treeAllowed(plan: DescentPlan, x: number, z: number, forestLane: (z: number) => number): boolean {
  if (Math.abs(x) > TREE_HALF_WIDTH || z > -184 || z <= TREE_BOTTOM_Z) return false;
  const clear = z > SEAM_Z ? FOREST_LANE_CLEAR : MEADOW_LANE_CLEAR;
  if (Math.abs(x - descentLaneX(z, forestLane, plan)) < clear) return false;
  return true;
}

/** The kernel's collision radius for a rock of `size` (src/mountains/rocks.ts). */
function rockReach(size: number): number {
  return Math.max(1.25, Math.min(3, size * 0.75 + 0.75));
}

/**
 * Trees and rocks for the added ground, reproducible per world seed. The stream is
 * private to this function: it draws nothing from `Math.random` or from the run's
 * named streams, so the canonical forest and every later consumer are unaffected.
 * `forestLane` is the forest's centre line (0 for the straight levels).
 */
export function descentObstacles(
  plan: DescentPlan, worldSeed: number, forestLane: (z: number) => number = () => 0,
): { trees: DescentTree[]; rocks: DescentRock[] } {
  const rng = mulberry32((worldSeed ^ 0x1d35c3a7) >>> 0);
  const trees: DescentTree[] = [];
  const rocks: DescentRock[] = [];
  // Nothing is placed against a cabin, whatever a later plan does with them.
  const clearOfCabins = (x: number, z: number, margin: number): boolean =>
    plan.colliders.every(collider => Math.hypot(x - collider.x, z - collider.z) >= collider.radius + margin);
  const addTree = (x: number, z: number, scale: number): void => {
    if (treeAllowed(plan, x, z, forestLane) && clearOfCabins(x, z, 3)) trees.push({ x, z, scale });
  };

  // The forest thins into the meadows: dense at the old tree line, gone by z = -236.
  for (let z = -187; z > -238; z -= 10) {
    const density = 0.7 * (1 - smootherstep01((-190 - z) / 46));
    for (let x = -72; x <= 72; x += 16) {
      const jx = x + rng() * 10 - 5, jz = z + rng() * 6 - 3;
      const keep = rng() < density, scale = 0.7 + rng() * 0.3;
      if (keep) addTree(jx, jz, Math.abs(jx - descentLaneX(jz, forestLane, plan)) < 14 ? scale * 0.85 : scale);
    }
  }

  // Groves on alternating sides of the lane where the meadows open.
  for (let i = 0; i < 2; i++) {
    const z = -218 - i * 10 - rng() * 3;
    const side = (i % 2 === 0 ? 1 : -1) * (rng() < 0.85 ? 1 : -1);
    const cx = meadowLaneX(plan, z) + side * (16 + rng() * 36);
    const count = 3 + Math.floor(rng() * 2), radius = 4 + rng() * 3;
    for (let k = 0; k < count; k++) {
      const a = rng() * Math.PI * 2, r = radius * Math.sqrt(rng());
      addTree(cx + r * Math.cos(a), z + r * Math.sin(a) * 0.8, 0.72 + rng() * 0.3);
    }
  }

  // The last young trees near the line.
  for (let i = 0; i < 3; i++) {
    const z = -221 - rng() * 17, side = rng() < 0.5 ? -1 : 1;
    addTree(meadowLaneX(plan, z) + side * (9 + rng() * 16), z, 0.55 + rng() * 0.2);
  }

  // Boulders. Every one keeps its edge `room` metres from the line at its own depth,
  // stands off the cabins, and leaves the creek open from the rider's approach to
  // the end of the landing.
  const course = plan.course;
  const shape = CREEK_SHAPES[plan.creek];
  const addRock = (x: number, z: number, size: number, room: number): void => {
    const reach = rockReach(size);
    const past = creekCentreZ(x) - z;
    if (past > -(shape.nearBank + CREEK_APPROACH) && past < shape.farBank + CREEK_LANDING) return;
    if (z > BOULDER_TOP_Z || z < BOULDER_BOTTOM_Z) return;
    if (Math.abs(x - meadowLaneX(plan, z)) - reach >= room && clearOfCabins(x, z, reach)) rocks.push({ x, z, size });
  };

  // The gardens. Boulders step outward from the line on both sides, each a little
  // up or down the slope of the band's centre, so the band reads as scattered rock
  // and its gaps are staggered. The line passes through the widest gap.
  // Every second garden is shifted by half a gap, so one garden's gaps face
  // the next one's boulders and no straight path off the line runs through all.
  (GARDEN_Z[course.gardens] ?? []).forEach((centre, garden) => {
    const shift = garden % 2 === 1 ? 0.5 : 0;
    for (let k = 0; k < course.gardenRocks; k++) {
      for (const side of [1, -1]) {
        const size = 1.3 + rng() * 0.8, z = centre + (rng() * 2 - 1) * GARDEN_HALF_DEPTH;
        const out = k === 0 ? rng() * 1.5 : (k + shift) * course.gardenGap + (rng() * 2 - 1) * 1.5;
        addRock(meadowLaneX(plan, z) + side * (course.room + rockReach(size) + out), z, size, course.room);
      }
    }
  });

  // Strays between the gardens, never as close to the line as a garden's own.
  const strayRoom = course.room + STRAY_EXTRA_ROOM;
  for (let i = 0; i < course.strays; i++) {
    const z = BOULDER_TOP_Z - rng() * (BOULDER_TOP_Z - BOULDER_BOTTOM_Z), side = i % 2 === 0 ? 1 : -1;
    const size = 1.0 + rng() * 1.4;
    addRock(meadowLaneX(plan, z) + side * (strayRoom + rockReach(size) + rng() * 40), z, size, strayRoom);
  }
  return { trees, rocks };
}
