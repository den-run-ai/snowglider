// @ts-check
// arrival-timeline-tests.js — pure timeline, pose and framing math of the
// finish arrival (src/game/arrival-timeline.ts). No scene, DOM or clock: the
// module is a function of the state at the line and the seconds since it.
//
// Run via:  node tests/arrival-timeline-tests.js
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS' : 'FAIL'}: ${name}`); cond ? pass++ : fail++; }

// The rendered ground: the mesh ends at z = -200, five units past the line.
const BOUNDS = { minX: -148.4, maxX: 148.4, minZ: -198.4, maxZ: 198.4 };
const LINE = -195;
const POLES = [{ x: -14, z: LINE, radius: 0.35 }, { x: 14, z: LINE, radius: 0.35 }];
// Speeds at the line measured on the four levels (coasting to a full tuck),
// plus absurd ones.
const SPEEDS = [0, 0.4, 1.2, 1.8, 4.9, 7.7, 10.2, 11.5, 30, 400];

function entry(overrides = {}) {
  return { x: 0, z: LINE - 0.05, vx: 0, vz: -4.9, yaw: Math.PI, bounds: BOUNDS, obstacles: POLES, towardX: 0, ...overrides };
}

async function main() {
  const timeline = await import('../src/game/arrival-timeline.ts');
  const {
    planArrival, arrivalPose, sprayHash, sprayRate, fitArrivalFrame,
    ARRIVAL_CELEBRATE_AT, ARRIVAL_CAMERA_SECONDS, ARRIVAL_TIME_AT, ARRIVAL_BEST_AT, ARRIVAL_REVEAL_AT,
    ARRIVAL_END_AT, ARRIVAL_CONFETTI, ARRIVAL_CONFETTI_LIFE, ARRIVAL_WIDE_ASPECT,
  } = timeline;

  console.log('--- the stop stays on ground that exists ---');
  const realRandom = Math.random;
  let randomCalls = 0;
  Math.random = () => { randomCalls++; return realRandom(); };
  {
    let onGround = true, stops = true, settles = true, deepest = 0;
    for (const speed of SPEEDS) {
      for (const [vx, x, depth] of [[0, 0, 0.05], [0.4, 9, 0.01], [-0.7, -11, 0.2], [0.9, 60, 0.19], [-0.2, -119, 0.1]]) {
        const start = entry({ x, z: LINE - depth, vx: vx * speed, vz: -speed, towardX: 0 });
        const plan = planArrival(start);
        for (let i = 0; i <= 400; i++) {
          const pose = arrivalPose(plan, i / 100);
          if (!(pose.z >= BOUNDS.minZ - 1e-9 && pose.x >= BOUNDS.minX && pose.x <= BOUNDS.maxX)) onGround = false;
          deepest = Math.min(deepest, pose.z);
        }
        const rest = arrivalPose(plan, plan.duration);
        if (Math.hypot(rest.x - plan.x1, rest.z - plan.z1) > 1e-9 || rest.vx !== 0 || rest.vz !== 0) stops = false;
        const late = arrivalPose(plan, 60);
        if (Math.abs(late.x - plan.x1) + Math.abs(late.z - plan.z1) + Math.abs(late.skid) > 1e-9) settles = false;
      }
    }
    check(`every sampled pose is on the rendered snow (deepest z ${deepest.toFixed(2)}, mesh ends at -200)`, onGround);
    check('he is at the planned stop, standing still, when the stop ends', stops);
    check('long after the line he has not moved from the stop', settles);
  }
  {
    const plan = planArrival(entry());
    check('with room he stands at least three units past the line, clear of the banner',
      plan.z1 <= LINE - 3 && plan.z1 >= BOUNDS.minZ);
    const slow = planArrival(entry({ vz: -1.2 })), fast = planArrival(entry({ vz: -11.5 }));
    check('a slow and a fast crossing stand at the same mark',
      Math.abs(slow.z1 - fast.z1) < 1e-9 && Math.abs(slow.x1 - fast.x1) < 1e-9);
    check('a slow crossing takes longer to stop than a fast one, within about a second',
      slow.duration > fast.duration && slow.duration <= 1.3 && fast.duration >= 0.75);
    const tight = planArrival(entry({ z: -198.1 }));
    check('almost no ground ahead shortens the stop instead of leaving the mesh',
      tight.z1 >= BOUNDS.minZ && tight.z0 - tight.z1 < 0.31 && Math.abs(tight.x1) < 0.25);
    const edge = planArrival(entry({ z: BOUNDS.minZ }));
    check('no ground ahead turns him on the spot', Math.abs(edge.z1 - BOUNDS.minZ) < 1e-9 && Math.abs(edge.x1) < 1e-9);
  }

  console.log('--- the hook and the camera seat ---');
  {
    const fromLeft = planArrival(entry({ x: -9 })), fromRight = planArrival(entry({ x: 9 }));
    check('he hooks toward the middle of the arch', fromLeft.x1 > -9 && fromRight.x1 < 9);
    const blocked = planArrival(entry({ x: -9, obstacles: [...POLES, { x: -5.3, z: -198.3, radius: 1 }] }));
    check('an obstacle on the preferred side turns him the other way', blocked.x1 < -9);
    const boxed = planArrival(entry({ obstacles: [{ x: 2.5, z: -198, radius: 1.5 }, { x: -2.5, z: -198, radius: 1.5 }] }));
    check('with no room on either side he stops on his travel line', Math.abs(boxed.x1) < 1e-9);

    let faces = true, uphill = true, hookSide = true, comesRound = true;
    for (const x of [-12, -3, 0, 4, 11]) {
      for (const vx of [-1.5, 0, 1.5]) {
        const plan = planArrival(entry({ x, vx }));
        const end = arrivalPose(plan, 10);
        const dx = plan.seat.x - plan.x1, dz = plan.seat.z - plan.z1, distance = Math.hypot(dx, dz);
        if (Math.sin(end.yaw) * dx / distance + Math.cos(end.yaw) * dz / distance < 1 - 1e-9) faces = false;
        if (!(plan.seat.z > LINE + 3)) uphill = false;
        // Crossing straight down the hill, the seat is on the side he hooks to.
        if (vx === 0 && Math.sign(dx) !== Math.sign(plan.x1 - plan.x0)) hookSide = false;
        if (Math.abs(plan.turn) < 0.35 || Math.abs(plan.turn) > Math.PI * 2) comesRound = false;
      }
    }
    check('he ends facing the camera seat', faces);
    check('the seat is up the hill, with the arch between it and him', uphill);
    check('the seat is on the side he hooks to, so he comes round the short way', hookSide);
    check('the turn is a real swing, never a twitch and never more than one turn', comesRound);

    // Crossing at an angle, a full hook toward the centre would swing past the
    // last row of snow: he slides a little less far and still turns that way.
    const angled = planArrival(entry({ x: -6, vx: -1.5 }));
    const straight = planArrival(entry({ x: -6 }));
    let angledOnGround = true;
    for (let t = 0; t <= 2; t += 0.02) if (arrivalPose(angled, t).z < BOUNDS.minZ - 1e-6) angledOnGround = false;
    check('crossing at an angle he still hooks toward the centre, on a shorter slide that stays on the ground',
      angledOnGround && angled.x1 > -6 && straight.x1 > -6
      && Math.hypot(angled.x1 - angled.x0, angled.z1 - angled.z0) < Math.hypot(straight.x1 - straight.x0, straight.z1 - straight.z0)
      && angled.z1 < LINE - 2.2);
    // Heading out toward the right pole: he turns back under the arch.
    const pinned = planArrival(entry({ x: 11, vx: 1.5 }));
    const poleGap = (() => {
      const [ax, az, bx, bz] = [pinned.x1, pinned.z1, pinned.seat.x, pinned.seat.z];
      const t = Math.max(0, Math.min(1, ((14 - ax) * (bx - ax) + (LINE - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
      return Math.hypot(14 - ax - (bx - ax) * t, LINE - az - (bz - az) * t);
    })();
    check('beside a pole he hooks back toward the centre and the seat looks well past the pole',
      pinned.x1 < 11 && pinned.seat.x < pinned.x1 && poleGap >= 0.35 + 3);

    const open = planArrival(entry());
    const tree = { x: open.x1 + (open.seat.x - open.x1) * 0.75, z: open.z1 + (open.seat.z - open.z1) * 0.75, radius: 3.5 };
    const moved = planArrival(entry({ obstacles: [...POLES, tree] }));
    const gap = (() => {
      const ax = moved.x1, az = moved.z1, bx = moved.seat.x, bz = moved.seat.z;
      const t = Math.max(0, Math.min(1, ((tree.x - ax) * (bx - ax) + (tree.z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2)));
      return Math.hypot(tree.x - ax - (bx - ax) * t, tree.z - az - (bz - az) * t);
    })();
    check('a tree on the first sight line moves the seat to a clear one', gap >= tree.radius + 3
      && (moved.seat.x !== open.seat.x || moved.seat.z !== open.seat.z));
    check('the seat distance follows the request',
      Math.abs(Math.hypot(open.seat.x - open.x1, open.seat.z - open.z1) - 12.5) < 1e-9
      && Math.abs(Math.hypot(...(p => [p.seat.x - p.x1, p.seat.z - p.z1])(planArrival(entry({ seatDistance: 16 })))) - 16) < 1e-9);
  }

  console.log('--- the pose through the stop ---');
  {
    let carries = true, smoothPath = true, smoothYaw = true, acrossEarly = true, upright = true;
    for (const speed of [1.8, 4.9, 7.7, 11.5]) {
      const plan = planArrival(entry({ vz: -speed }));
      const first = arrivalPose(plan, 0);
      // The first frame carries the speed and heading he crossed with.
      if (Math.abs(Math.hypot(first.vx, first.vz) - speed) > 1e-6 || first.vz >= 0 || first.yaw !== plan.yaw0) carries = false;
      let previous = first, peak = 0;
      for (let i = 1; i <= 480; i++) {
        const pose = arrivalPose(plan, i / 240);
        const step = Math.hypot(pose.x - previous.x, pose.z - previous.z);
        peak = Math.max(peak, step * 240);
        if (Math.abs(pose.yaw - previous.yaw) > 0.06) smoothYaw = false;
        previous = pose;
      }
      // No lurch: the fastest displayed speed is his own or a brisk glide.
      if (peak > Math.max(speed, 6) * 1.25) smoothPath = false;
      const mid = arrivalPose(plan, plan.duration * 0.4);
      const turned = Math.abs(mid.yaw - plan.yaw0);
      if (turned < 1.1 || turned > 2.2) acrossEarly = false;
      const rest = arrivalPose(plan, 2);
      if (rest.edge !== 0 || rest.lean !== 0 || Math.abs(rest.crouch - 1) > 1e-9) upright = false;
    }
    check('the first frame carries his speed and heading at the line', carries);
    check('no frame moves him faster than his own speed or a brisk glide', smoothPath);
    check('the heading turns without a jump at 240 Hz', smoothYaw);
    check('the skis are thrown across the travel line early in the stop', acrossEarly);
    check('he stands upright and flat on his skis once stopped', upright);

    const plan = planArrival(entry());
    const bite = arrivalPose(plan, 0.15);
    check('the edges bite at once and the squat follows', bite.skid > 0.8 && bite.crouch < 0.95 && Math.abs(bite.edge) > 0.2);
    check('edge and lean roll toward the side he hooks to',
      Math.sign(bite.edge) === plan.side && Math.sign(bite.lean) === plan.side);
    const pop = arrivalPose(plan, ARRIVAL_CELEBRATE_AT + 0.17);
    check('the celebration pops him up past his standing height', pop.crouch > 1.02);
    const a = arrivalPose(plan, 0.731), b = arrivalPose(plan, 0.731);
    check('the same seconds give the same pose (no hidden state)', JSON.stringify(a) === JSON.stringify(b));
    check('a negative or non-finite time reads as the line',
      JSON.stringify(arrivalPose(plan, -3)) === JSON.stringify(arrivalPose(plan, 0))
      && JSON.stringify(arrivalPose(plan, NaN)) === JSON.stringify(arrivalPose(plan, 0)));
  }
  {
    let finite = true;
    const bad = [NaN, Infinity, -Infinity];
    for (const value of bad) {
      for (const key of ['x', 'z', 'vx', 'vz', 'yaw', 'towardX', 'seatDistance']) {
        const plan = planArrival(entry({ [key]: value }));
        const numbers = [plan.x1, plan.z1, plan.cx, plan.cz, plan.turn, plan.duration, plan.launch, plan.power, plan.seat.x, plan.seat.z];
        const pose = arrivalPose(plan, 0.5);
        if (![...numbers, pose.x, pose.z, pose.yaw, pose.vx, pose.vz, pose.skid, pose.edge, pose.lean, pose.crouch].every(Number.isFinite)) finite = false;
      }
    }
    check('non-finite input never reaches the plan or the pose', finite);
  }

  console.log('--- spray, confetti and the order of events ---');
  {
    let inRange = true;
    const seen = new Set();
    for (let i = 0; i < 500; i++) for (let c = 0; c < 7; c++) {
      const value = sprayHash(i, c);
      if (!(value >= 0 && value < 1)) inRange = false;
      seen.add(value);
    }
    check('spray values are in [0, 1) and well spread', inRange && seen.size > 3400);
    check('spray values repeat exactly', sprayHash(41, 3) === sprayHash(41, 3));
    check('spray rate follows the skid and the power of the stop, and is NaN-safe',
      sprayRate(0, 1) === 0 && sprayRate(1, 1) > sprayRate(0.5, 1) && sprayRate(1, 1) > sprayRate(1, 0.4)
      && sprayRate(5, 5) === sprayRate(1, 1) && sprayRate(NaN, 1) === 0 && sprayRate(1, NaN) === 0);
    check('a stop from a tuck throws harder than a coasting one',
      planArrival(entry({ vz: -11.5 })).power === 1 && planArrival(entry({ vz: -1.2 })).power === 0.4);
    check('events come in order: celebrate, camera, time, best, recap, end',
      0 < ARRIVAL_CELEBRATE_AT && ARRIVAL_CELEBRATE_AT < ARRIVAL_CAMERA_SECONDS && ARRIVAL_CAMERA_SECONDS <= ARRIVAL_TIME_AT
      && ARRIVAL_TIME_AT < ARRIVAL_BEST_AT && ARRIVAL_BEST_AT < ARRIVAL_REVEAL_AT && ARRIVAL_REVEAL_AT < ARRIVAL_END_AT);
    check('the recap comes in about three seconds after the line', ARRIVAL_REVEAL_AT >= 2.5 && ARRIVAL_REVEAL_AT <= 3.5);
    check('every confetti burst starts before the recap and has landed by the last frame',
      ARRIVAL_CONFETTI.length > 0 && ARRIVAL_CONFETTI[0].at === ARRIVAL_BEST_AT
      && ARRIVAL_CONFETTI.every(burst => burst.at < ARRIVAL_REVEAL_AT && burst.at + ARRIVAL_CONFETTI_LIFE <= ARRIVAL_END_AT));
    check('the confetti fits the shared pool of 250 with room to spare',
      ARRIVAL_CONFETTI.reduce((sum, burst) => sum + burst.count, 0) <= 200);
  }

  console.log('--- framing ---');
  {
    const up = 0.46, down = -0.44, half = 0.39;
    const ndc = (angle, frame) => Math.tan(angle - frame.pitch) / Math.tan(frame.fov * Math.PI / 360);
    const wide = fitArrivalFrame(up, down, half, 16 / 9);
    check('a wide screen puts the top near the top edge and the skis near the bottom',
      Math.abs(ndc(up, wide) - 0.9) < 1e-6 && Math.abs(ndc(down, wide) + 0.86) < 1e-6);
    check('a wide screen turns the lens so he stands left of the docked recap', wide.aside > 0.1);
    // A tall screen stands further back, so the same rider spans smaller angles.
    const tall = fitArrivalFrame(0.3, -0.25, 0.15, 390 / 844);
    check('a tall screen keeps his skis above the bottom sheet and him centred',
      Math.abs(ndc(0.3, tall) - 0.9) < 1e-6 && Math.abs(ndc(-0.25, tall) + 0.14) < 1e-6 && tall.aside === 0);
    const narrow = fitArrivalFrame(0.3, -0.25, 0.3, 390 / 844);
    check('a lens set by his width keeps the top where it belongs',
      narrow.fov > tall.fov && Math.abs(ndc(0.3, narrow) - 0.9) < 1e-6 && ndc(-0.25, narrow) > -0.14);
    let bounded = true;
    for (const aspect of [0.2, 0.46, 1, ARRIVAL_WIDE_ASPECT, 16 / 9, 21 / 9, 5, NaN, Infinity]) {
      for (const [a, b, c] of [[1.4, -1.4, 1.4], [0.01, 0, 0], [NaN, NaN, NaN], [0.46, -0.44, 0.39], [-0.2, 0.3, 0.1]]) {
        const frame = fitArrivalFrame(a, b, c, aspect);
        if (!(frame.fov >= 30 - 1e-9 && frame.fov <= 84 + 1e-9 && Number.isFinite(frame.pitch) && Number.isFinite(frame.aside))) bounded = false;
      }
    }
    check('the lens stays between 30 and 84 degrees for any screen and any input', bounded);
  }

  Math.random = realRandom;
  check('no part of the plan, pose or framing draws from Math.random', randomCalls === 0);

  console.log(`\nARRIVAL TIMELINE TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error('arrival timeline test harness crashed:', err); process.exit(1); });
