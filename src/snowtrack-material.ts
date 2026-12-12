// Shade only the footprint. The terrain's texture and tree shadows remain
// visible through the translucent compressed base and the displaced powder.
import * as THREE from 'three';
import { Sky } from './sky.js';

export function grooveMaterial(): THREE.ShaderMaterial {
  const sun = new THREE.Vector3();
  const material = new THREE.ShaderMaterial({
    name: 'CarvedSnow',
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
    uniforms: { sun: { value: sun } },
    vertexShader: /* glsl */`
      attribute vec4 profile;
      uniform vec3 sun;
      varying vec3 vProfile;
      varying vec2 vSnow;
      void main() {
        vProfile = vec3(profile.xy, dot(profile.zw, sun.xz));
        vSnow = position.xz;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */`
      varying vec3 vProfile;
      varying vec2 vSnow;

      // Continuous, world-locked noise. It never starts over at a mesh edge.
      float grain(vec2 p) {
        vec3 q = fract(p.xyx * vec3(0.1031, 0.1030, 0.0973));
        q += dot(q, q.yzx + 33.33);
        return fract((q.x + q.y) * q.z);
      }
      float powder(vec2 p) {
        vec2 base = floor(p), w = smoothstep(0.0, 1.0, fract(p));
        return mix(mix(grain(base), grain(base + vec2(1,0)), w.x),
                   mix(grain(base + vec2(0,1)), grain(base + vec2(1,1)), w.x), w.y);
      }

      void main() {
        float clump = powder(vSnow * 4.5);
        float fine = powder(vSnow * 19.0);
        float u = vProfile.x;
        float edge = abs(u) + (clump - 0.5) * 0.18 + (fine - 0.5) * 0.10;
        float aa = min(0.20, fwidth(u) * 0.5);
        float light = clamp(u * vProfile.z * 2.0, -1.0, 1.0);
        float base = 1.0 - smoothstep(0.28 - aa, 0.56 + aa, edge);
        float wall = 1.0 - smoothstep(0.0, 0.19 + aa, abs(edge - 0.36));
        float rim = 1.0 - smoothstep(0.0, 0.27 + aa, abs(edge - 0.61));
        float shade = base * 0.16 + wall * (0.17 + 0.15 * light);
        float shine = rim * (0.31 + 0.16 * light) * (0.35 + 0.9 * clump + 0.35 * fine);
        float opacity = shade + shine;
        vec3 tint = mix(vec3(0.12, 0.20, 0.32), vec3(1.0, 0.99, 0.96),
                        shine / max(opacity, 0.001));
        float feather = 1.0 - smoothstep(0.75, 1.0, abs(u));
        gl_FragColor = vec4(tint, opacity * feather * vProfile.y);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }
    `
  });
  material.onBeforeRender = () => { Sky.getSunDirection(sun); };
  return material;
}
