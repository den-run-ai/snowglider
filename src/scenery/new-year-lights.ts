import * as THREE from 'three';
import { Trees, type TreePosition } from '../trees.js';
import { Wind } from '../wind.js';
import { makeSceneryRng } from './scenery-rng.js';

// A single draw for the forest. Each point is a lamp with a warm filament,
// saturated glass and a wide, soft halo. Depth testing hides the back strand.
const vertexShader = `
  attribute vec3 aClassic;
  attribute vec3 aLamp;
  uniform float uEz;
  uniform float uHeight;
  uniform float uSeconds;
  uniform vec2 uWind;
  varying vec4 vLamp;

  void main() {
    // The strands follow the same root phase and gust as the host pine.
    float phase = aLamp.x;
    float wave = sin(uSeconds * 2.85 - phase) + 0.2 * sin(uSeconds * 5.985 - phase * 1.7);
    float bend = (0.9 + 0.1 * sin(phase * 5.7 + 2.1)) * (0.4 + 0.75 * wave);
    vec3 p = mix(aClassic, position, uEz);
    p.xz += uWind * bend * mix(1.0, aLamp.y, uEz);
    vec4 eye = modelViewMatrix * vec4(p, 1.0);
    gl_Position = projectionMatrix * eye;
    float depth = max(1.0, -eye.z);
    // Preserve a readable pinprick at distance without speckling the horizon.
    float diameter = 0.43 * uHeight * projectionMatrix[1][1] / depth;
    gl_PointSize = clamp(diameter, 7.0, 74.0);
    float glow = 0.87 + 0.13 * sin(2.1 * uSeconds + aLamp.z);
    vLamp = vec4(color, glow * (1.0 - smoothstep(40.0, 88.0, depth)));
  }
`;

const fragmentShader = `
  varying vec4 vLamp;
  void main() {
    vec2 uv = 2.0 * gl_PointCoord - 1.0;
    float r2 = dot(uv, uv);
    float glass = 1.0 - smoothstep(0.012, 0.067, r2);
    float core = 1.0 - smoothstep(0.0, 0.018, r2);
    float halo = 0.64 * exp(-5.5 * r2);
    vec3 light = mix(vLamp.rgb, vec3(1.0, 0.94, 0.8), 0.82 * core);
    gl_FragColor = vec4(light, vLamp.a * min(1.0, glass + halo));
    #include <colorspace_fragment>
  }
`;

/** Spiral garlands on the existing piste-side trees. Built inside the event's
 * private UUID scope. The parent supplies zero seconds for reduced motion. */
export function createTreeLights(trees: readonly TreePosition[], mobile: boolean) {
  const rng = makeSceneryRng(2027);
  const palette = [0xff392f, 0xffc34d, 0x3cfabe, 0xffdb72, 0x3abfff, 0xff568a]
    .map(hex => new THREE.Color(hex));
  const positions: number[] = [], classic: number[] = [], colors: number[] = [], lamps: number[] = [];
  const count = mobile ? 48 : 68;
  for (const { x, y, z, scale } of trees) {
    if (Trees.ezDetailForPlacement(x, z) !== 'near') continue;
    const start = rng() * 2 * Math.PI;
    const first = Math.floor(rng() * palette.length);
    // More bulbs per turn near the skirt. A small droop between branch
    // tips keeps each strand from reading as a rigid helix.
    for (let i = 0; i < count; i++) {
      const u = i / (count - 1);
      const t = 0.6 * u + 0.4 * u * u;
      const angle = start + t * Math.PI * (mobile ? 6.5 : 8);
      const dx = Math.cos(angle) * scale, dz = Math.sin(angle) * scale;
      const base = y - 0.8 + 0.13 * Math.cos(3 * angle) * scale;
      const radius = 1.95 - 1.5 * t;
      positions.push(x + radius * dx, base + (2.35 + 6.25 * t) * scale, z + radius * dz);
      // The synchronous classic forest and the offline fallback are shorter.
      const cone = 1.52 - 1.0 * t;
      classic.push(x + cone * dx, base + (1.5 + 2.4 * t) * scale, z + cone * dz);
      const c = palette[(i + first) % palette.length]!;
      colors.push(c.r, c.g, c.b);
      lamps.push(x * 0.35 + z * 0.27, 0.235 + 0.625 * t, start + i * 0.48);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('aClassic', new THREE.Float32BufferAttribute(classic, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('aLamp', new THREE.Float32BufferAttribute(lamps, 3));
  const uniforms = {
    uSeconds: { value: 0 }, uHeight: { value: 0 }, uEz: { value: 0 },
    uWind: { value: new THREE.Vector2() },
  };
  const material = new THREE.ShaderMaterial({
    name: 'NewYearTreeLights', vertexShader, fragmentShader, uniforms,
    vertexColors: true, transparent: true, depthWrite: false, toneMapped: false,
  });
  const object = new THREE.Points(geometry, material);
  object.name = 'NewYearTreeLights';
  const size = new THREE.Vector2();
  const ezEnabled = Trees.isEzForestEnabled();
  object.onBeforeRender = (renderer, scene) => {
    uniforms.uHeight.value = renderer.getDrawingBufferSize(size).y;
    // A slow or failed lazy load can temporarily show cones and then upgrade.
    if (ezEnabled && !uniforms.uEz.value && scene.children.some(o => o.userData.forestPart === 'ezLeaves')) {
      uniforms.uEz.value = 1;
    }
  };

  function update(seconds: number): void {
    object.visible = geometry.getAttribute('position').count > 0 && Trees.treeCollidersReady();
    uniforms.uSeconds.value = seconds;
    const w = Wind.sample();
    const amp = seconds > 0 ? 0.9 * Trees.treeSwayAmplitude(w.strength) : 0;
    uniforms.uWind.value.set(w.dirX * amp, w.dirZ * amp);
  }
  update(0);
  return { object, update };
}
