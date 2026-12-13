// Wind-scoured granite on the steep walls of the winding runs. The same
// indexed terrain still supplies height, collision, shadows and track memory.
import * as THREE from 'three';
import { LANE_Z_BOTTOM, LANE_Z_TOP } from '../course-line.js';
import { corridorSection, corridorWallHeight, GRID_STEP } from './terrain.js';
import { terrainRidgeField } from './noise.js';

/** Exposure follows the wall itself, not just pitch. Keep steep kickers,
 * the snow apron at the foot of a bank, and the flatter rim in powder. */
export function bankExposure(x: number, z: number, normalY: number): number {
  const wall = corridorWallHeight(x, z);
  if (wall <= 1 || normalY >= 0.83) return 0;
  const { smoothstep } = THREE.MathUtils;
  const pitch = 1 - smoothstep(normalY, 0.6, 0.83);
  const apron = smoothstep(wall, 1, 3.5);
  return pitch * apron * (0.93 + 0.79 * terrainRidgeField(x * 1.6, z * 1.6));
}

/** Bake jointed strata into the spare blue channel of the roughness map.
 * Offset cells fracture a tilted seam into irregular slabs. Wrap their seeds
 * but retain unwrapped distances so the mipmapped tile joins at both edges. */
export function bankSlabTone(u: number, v: number): number {
  const cols = 7, rows = 18;
  const x = (u - Math.floor(u)) * cols, y = (v - Math.floor(v)) * rows;
  let first = Infinity, second = Infinity, light = 0;
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const a = Math.floor(x) + i, b = Math.floor(y) + j;
      let h = Math.imul((a + cols) % cols, 0x27d4eb2d) ^ Math.imul((b + rows) % rows, 0x165667b1);
      h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
      const dx = x - a - 0.1 - (h & 255) / 320;
      const dy = y - b - 0.04 - ((h >>> 8) & 255) / 278;
      const d = dx * dx + dy * dy;
      if (d < first) {
        second = first;
        first = d;
        light = 0.24 + ((h >>> 16) & 255) / 436 + dy * 0.19;
      } else if (d < second) second = d;
    }
  }
  return light * (0.63 + 0.37 * THREE.MathUtils.smoothstep(second - first, 0, 0.18));
}

/** Wind-brushed snow follows the changing course direction. Send the signed
 * offset, not a mask: interpolating a narrow mask across 2 m triangles makes
 * saw teeth at tight bends. The transverse scale keeps diagonal sections
 * readable. Leave the takeoff edge and the drop beyond it in natural snow. */
export function brushedSnowRow(z: number) {
  const section = corridorSection(z);
  if (!section) return { center: 0, across: 1, strength: 0 };
  const { center, across, lipDistance, halfWidth } = section;
  const { smoothstep, clamp } = THREE.MathUtils;
  const fade = smoothstep(lipDistance, GRID_STEP, GRID_STEP + 7)
    * smoothstep(z, LANE_Z_BOTTOM - 1, LANE_Z_BOTTOM + 8)
    * (1 - smoothstep(z, LANE_Z_TOP, LANE_Z_TOP + 5));
  const drift = terrainRidgeField(center * 2.7, z * 2.7);
  return {
    center,
    across: Math.max(across, 3.8 / halfWidth),
    strength: fade * clamp(0.81 + drift * 0.67, 0.48, 1)
  };
}

/** Project the rock in metres along the wall to avoid vertical stretching.
 * Both surfaces share one draw and one mipmapped tile. Only wall pixels need
 * the second sample. Derivatives must be taken before the conditional. */
export function applyBankRock(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial): void {
  const { position, normal } = geometry.attributes;
  if (!position || !normal) return;
  const exposure = new Float32Array(position.count);
  const brush = new Float32Array(position.count * 3);
  let previousZ = NaN;
  let row: ReturnType<typeof brushedSnowRow> | undefined;
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i), z = position.getZ(i);
    exposure[i] = bankExposure(x, z, normal.getY(i));
    if (!row || previousZ !== z) {
      row = brushedSnowRow(z);
      previousZ = z;
    }
    brush[i * 3] = x - row.center;
    brush[i * 3 + 1] = row.across;
    brush[i * 3 + 2] = row.strength;
  }
  geometry.setAttribute('snowBrush', new THREE.BufferAttribute(brush, 3));
  geometry.setAttribute('bankExposure', new THREE.BufferAttribute(exposure, 1));
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float bankExposure;
        attribute vec3 snowBrush;
        varying vec3 vBrush;
        varying vec3 vBank;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBrush = snowBrush;
        vBank = vec3(bankExposure, position.z + 0.73 * position.y, dot(position, vec3(0.12, 1.0, -0.15)));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBrush;\nvarying vec3 vBank;')
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        #ifdef USE_ROUGHNESSMAP
          vec2 wallUv = vBank.yz / 13.0;
          vec2 dxWall = dFdx(wallUv), dyWall = dFdy(wallUv);
          float weather = texelRoughness.r - 0.5;
          // A broken, soft shoulder on the lee side. Use the existing grain
          // and leave the packed-track and lighting terms underneath intact.
          float across = vBrush.x * vBrush.y;
          float drift = across + weather * 1.2;
          // Feathery streaks vary with the surface instead of tracing the
          // edges of a painted lane. Fade fine relief with distance.
          float grain = clamp(1.0 - fwidth(across) * 3.0, 0.0, 1.0);
          float fleck = 1.0 + 0.16 * grain * sin(9.0 * across + weather * 5.0);
          float veil = smoothstep(-2.6, -0.4, drift) * (1.0 - smoothstep(0.2, 3.25, drift));
          float breeze = vBrush.z * veil * fleck * (0.68 + 0.32 * smoothstep(7.0, 20.0, vViewPosition.z));
          diffuseColor.rgb *= 1.0 - vec3(0.236, 0.113, 0.014) * breeze;
          roughnessFactor *= 1.0 - 0.14 * breeze;
          if (vBank.x > 0.05) {
            vec2 detail = textureGrad(roughnessMap, wallUv + vec2(0.043, 0.022) * weather, dxWall, dyWall).rb - 0.5;
            float stone = smoothstep(0.62, 0.74, vBank.x + 0.60 * weather + 0.34 * detail.x + 0.17 * detail.y);
            float shade = clamp(1.0 + 0.5 * detail.x + 1.16 * detail.y + 0.43 * weather, 0.32, 1.75);
            vec3 granite = vec3(0.37, 0.38, 0.4) * shade;
            diffuseColor.rgb *= mix(vec3(1.0), granite, stone);
            roughnessFactor = mix(roughnessFactor, 0.94, stone);
          }
        #endif`);
  };
  material.customProgramCacheKey = () => 'bank-rock-brushed-snow-v2';
}
