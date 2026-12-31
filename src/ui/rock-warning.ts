// A single warning for the rider's line of travel. This is a heads-up cue,
// not a hit prediction: a subsequent turn or a jump can clear the obstacle.
import { Vector3, type Camera } from 'three';
import { rockCollisionRadius, type RockPosition, type RockHazardPosition } from '../mountains/rocks.js';

type Point = { x: number; z: number };
type Obstacle = RockPosition & Partial<Pick<RockHazardPosition, 'kind' | 'topY'>>;

/** Look about two seconds ahead, with some room to steer on a slow approach.
 * Only search the collision list. Small scenery and long-course cabins do not
 * belong here. The closest approaching edge wins, independent of build order. */
export function approachingRock(
  pos: Point, velocity: Point, rocks: readonly Obstacle[],
): Obstacle | null {
  const speed = Math.hypot(velocity.x, velocity.z);
  if (!(speed > 0.5)) return null;
  const ux = velocity.x / speed, uz = velocity.z / speed;
  let nearest = Math.max(9, Math.min(32, 2.1 * speed));
  let target: Obstacle | null = null;
  for (const rock of rocks) {
    if (rock.kind === 'cabin') continue;
    const dx = rock.x - pos.x, dz = rock.z - pos.z;
    const ahead = dx * ux + dz * uz;
    if (ahead <= 0 || ahead > nearest + 4) continue;
    const lateral = dx * uz - dz * ux;
    // One metre of leeway for turns and near misses, including on narrow screens.
    const radius = rockCollisionRadius(rock.size) + 1;
    if (lateral * lateral >= radius * radius) continue;
    const edge = ahead - Math.sqrt(radius * radius - lateral * lateral);
    if (edge < nearest) {
      nearest = edge;
      target = rock;
    }
  }
  return target;
}

/** Owned by the scene's canvas wrapper, which is removed on teardown.
 * Project AFTER rendering so the matrices include this frame's FOV and shake. */
export function createRockWarning(surface: HTMLElement | null | undefined) {
  if (!surface) return null;
  const marker = surface.ownerDocument.createElement('div');
  marker.className = 'rock-warning';
  marker.textContent = 'ROCK';
  marker.setAttribute('aria-hidden', 'true');
  marker.hidden = true;
  surface.appendChild(marker);
  const point = new Vector3();
  return (camera: Camera, pos: Point, velocity: Point, rocks: readonly Obstacle[]): void => {
    const rock = approachingRock(pos, velocity, rocks);
    if (rock) {
      point.set(rock.x, rock.topY ?? rock.y + rock.size, rock.z).project(camera);
      if (Math.abs(point.x) < 1 && Math.abs(point.y) < 1 && Math.abs(point.z) <= 1) {
        const top = 50 - point.y * 50;
        marker.style.left = (50 + point.x * 50) + '%';
        marker.style.top = top + '%';
        // Leave room above the skier in the closer Auto view. At the top
        // of the screen shorten the stem without moving its tip off the rock.
        marker.style.setProperty('--rock-top', top + 'dvh');
        marker.hidden = false;
        return;
      }
    }
    if (!marker.hidden) marker.hidden = true;
  };
}
