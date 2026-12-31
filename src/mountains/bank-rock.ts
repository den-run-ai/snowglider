// Wind-scoured granite on the steep walls of the winding runs. The same
// indexed terrain still supplies height, collision, shadows and track memory.
import * as THREE from 'three';
import { corridorWallHeight } from './terrain.js';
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

/** Project the rock in metres along the wall to avoid vertical stretching.
 * Both surfaces share one draw and one mipmapped tile. Only wall pixels need
 * the second sample. Derivatives must be taken before the conditional. */
export function applyBankRock(geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial): void {
  const { position, normal } = geometry.attributes;
  if (!position || !normal) return;
  const exposure = new Float32Array(position.count);
  for (let i = 0; i < position.count; i++) {
    exposure[i] = bankExposure(position.getX(i), position.getZ(i), normal.getY(i));
  }
  geometry.setAttribute('bankExposure', new THREE.BufferAttribute(exposure, 1));
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float bankExposure;
        varying vec3 vBank;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vBank = vec3(bankExposure, position.z + 0.73 * position.y, dot(position, vec3(0.12, 1.0, -0.15)));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBank;')
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        #ifdef USE_ROUGHNESSMAP
          vec2 wallUv = vBank.yz / 13.0;
          vec2 dxWall = dFdx(wallUv), dyWall = dFdy(wallUv);
          if (vBank.x > 0.05) {
            float weather = texelRoughness.r - 0.5;
            vec2 detail = textureGrad(roughnessMap, wallUv + vec2(0.043, 0.022) * weather, dxWall, dyWall).rb - 0.5;
            float stone = smoothstep(0.62, 0.74, vBank.x + 0.60 * weather + 0.34 * detail.x + 0.17 * detail.y);
            float shade = clamp(1.0 + 0.5 * detail.x + 1.16 * detail.y + 0.43 * weather, 0.32, 1.75);
            vec3 granite = vec3(0.113, 0.119, 0.133) * shade;
            diffuseColor.rgb *= mix(vec3(1.0), granite, stone);
            roughnessFactor = mix(roughnessFactor, 0.94, stone);
          }
        #endif`);
  };
  material.customProgramCacheKey = () => 'bank-rock-v1';
}
