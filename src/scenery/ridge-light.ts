// The panorama is a ring, so the two ends of its unwrapped horizontal
// coordinate must sample exactly the same rock. Use integer multiples of
// 256 cells around a turn at each scale. Coordinates stay on the mountain
// as the camera moves, including during a full orbit.
import * as THREE from 'three';
import { Sky } from '../sky.js';

const ridgeFunctions = /* glsl */`
  varying vec4 vRelief;
  varying float vAerial;
  uniform float evening;
  float crag(vec2 p) {
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 i = floor(p);
    vec2 x = mod(i.x + vec2(0.0, 1.0), 256.0);
    vec4 h = fract(x.xyxy * 0.1031 + (i.y + vec4(0., 0., 1., 1.)) * 0.11369);
    h *= h + 17.17;
    h = fract(h * (h + 3.13));
    vec2 row = mix(h.xz, h.yw, f.x);
    return mix(row.x, row.y, f.y) - 0.5;
  }
`;

const ridgeDetail = /* glsl */`
  // x follows a folded spur downhill, y is elevation, z is the
  // sheltered snow fraction, w the height above the foot of this spur.
  vec2 p = vRelief.xy;
  float warp = crag(p);
  vec2 chute = vec2(p.x * 2.0 + p.y * 0.8, p.y * 2.6) + warp;
  float blades = crag(chute);
  // Bedding cuts across the chutes. Fade out subpixel fractures in
  // distant views so fine ledges don't glitter while the player turns.
  vec2 strata = vec2(p.x * 4.0, 8.0 * p.y + 2.0 * p.x) + blades * 1.5;
  float grain = crag(strata) * (1.0 - smoothstep(0.55, 1.5, length(fwidth(strata))));
  float line = vRelief.z + warp * 0.46 + blades * 0.41 + grain * 0.56;
  float cover = smoothstep(0.30, 0.64, line);
  float delta = cover - vRelief.z;
  vec3 stone = max(vec3(0.08), diffuseColor.rgb + vec3(0.42, 0.39, 0.34) * delta);
  stone *= 1.0 + (0.34 * blades + 0.22 * grain) * (1.0 - 0.72 * cover);
  // Snow collects cool skylight at dusk. The last direct light survives
  // on the top lip while the dark stone falls into shadow.
  float lip = smoothstep(0.87, 1.0, vRelief.w) * cover;
  vec3 blueHour = stone * vec3(0.32, 0.46, 0.66) + lip * vec3(0.085, 0.088, 0.072);
  diffuseColor.rgb = mix(stone, blueHour, evening);
`;

/** One unlit program for the entire range. No shadow maps, reflection pass,
 *  noise textures, per-frame geometry uploads or lights. */
export function ridgeMaterial(): THREE.MeshBasicMaterial {
  const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true });
  const evening = { value: 0 };
  material.onBeforeRender = () => { evening.value = Sky.getAuroraStrength(); };
  material.onBeforeCompile = shader => {
    shader.uniforms.evening = evening;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 relief;\nattribute float aerial;\nvarying vec4 vRelief;\nvarying float vAerial;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvRelief = relief; vAerial = aerial;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + ridgeFunctions)
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + ridgeDetail)
      // Thin air above the inversion keeps the farther summits visible.
      // Combine the ring's baked depth with the changing camera distance.
      .replace('#include <fog_fragment>', `
        #ifdef FOG_EXP2
          #include <fog_fragment>
        #elif defined(USE_FOG)
          float haze = smoothstep(fogNear, fogFar, vFogDepth);
          float mist = 1.0 - smoothstep(0.28, 0.77, vRelief.w);
          float depth = 0.07 + 0.46 * vAerial + 0.22 * haze + 0.32 * mist;
          float veil = min(depth, 0.92) * (1.0 - 0.29 * evening);
          vec3 air = mix(fogColor, mix(vec3(0.54, 0.71, 0.94), vec3(0.23, 0.37, 0.59), evening), 0.5);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, air, veil);
        #endif`);
  };
  material.customProgramCacheKey = () => 'alpine-ridge-v1';
  return material;
}
