// Drive the page's live kernel, including its current collision arrays. Importing
// the kernel here would use a second, uninitialized world on the built site.
/**
 * @typedef {import('../../src/player-state.js').PlayerState} Player
 * @typedef {Pick<Player, 'pos' | 'velocity' | 'isInAir' | 'verticalVelocity' | 'jumpCooldown'> &
 *   Pick<import('../../src/game/scene-setup.js').SceneContext, 'snowman' | 'treePositions'> & {
 *   gameActive: boolean, simElapsed: number, showGameOver: (reason: string) => void,
 *   getTerrainHeight: (x: number, z: number) => number,
 *   getControls: typeof import('../../src/controls.js').Controls.getControls,
 *   updateSnowman: (dt: number) => void
 * }} Harness
 */

/**
 * @param {Harness} game
 * @param {{extended?: boolean, offset?: number, height?: number}} options
 */
export function stepAtTree(game, { extended = false, offset = 0, height = 0 } = {}) {
  const tree = game.treePositions.find(t => Math.abs(t.x) < 55 &&
    t.z > -180 && (extended ? t.z < -80 : t.z >= -80 && t.z < -20));
  if (!tree) throw new Error('Missing ' + (extended ? 'extended' : 'upper') + ' course tree');
  const { pos, velocity, snowman, gameActive, isInAir, verticalVelocity, jumpCooldown, simElapsed, showGameOver } = game;
  const controls = game.getControls();
  const old = { pos: { ...pos }, velocity: { ...velocity }, controls: { ...controls },
    position: snowman.position.clone(), rotation: snowman.rotation.clone() };
  /** @type {string[]} */
  const reasons = [];
  const dt = 1 / 60;
  try {
    game.showGameOver = reason => { reasons.push(reason); };
    game.gameActive = true;
    game.isInAir = height > 0;
    game.verticalVelocity = height ? -2 : 0;
    game.jumpCooldown = 1;
    Object.assign(controls, { left: false, right: false, up: false, down: false, jump: false });
    pos.x = tree.x + offset;
    pos.z = tree.z;
    pos.y = height ? tree.y + height : game.getTerrainHeight(pos.x, pos.z);
    const startY = pos.y;
    velocity.x = 0;
    velocity.z = -3;
    snowman.position.set(pos.x, pos.y, pos.z);
    game.updateSnowman(dt);
    const advanced = Math.abs(game.simElapsed - simElapsed - dt) < 1e-8 && pos.z < tree.z;
    const overlaps = Math.hypot(pos.x - tree.x, pos.z - tree.z) < 2.5;
    return {
      hit: advanced && overlaps && reasons.length === 1 && /hit a tree/.test(reasons[0]),
      cleared: advanced && overlaps && reasons.length === 0 && game.gameActive && game.isInAir &&
        pos.y < startY && pos.y > tree.y + 5,
      detail: 'tree z=' + tree.z.toFixed(2) + ', advanced=' + advanced + ', events=' + JSON.stringify(reasons)
    };
  } finally {
    Object.assign(game, { gameActive, isInAir, verticalVelocity, jumpCooldown, simElapsed, showGameOver });
    Object.assign(pos, old.pos);
    Object.assign(velocity, old.velocity);
    Object.assign(controls, old.controls);
    snowman.position.copy(old.position);
    snowman.rotation.copy(old.rotation);
  }
}
