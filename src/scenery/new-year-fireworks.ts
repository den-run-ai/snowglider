import * as THREE from 'three';
import { makeSceneryRng } from './scenery-rng.js';

// Time of the break, bearing and elevation above the pass (radians), radius,
// and shell colour. A low burst is already flowering at the start gate.
const SHOW = [
  [-0.42, -0.18, 0.135, 0.104, 0xffab33],
  [ 0.38,  0.23, 0.181, 0.122, 0xff316b],
  [ 1.35, -0.42, 0.212, 0.105, 0x37cfff],
  [ 1.76,  0.03, 0.148, 0.085, 0xff8428],
  [ 2.98,  0.38, 0.232, 0.126, 0xd467ff],
  [ 3.54, -0.24, 0.183, 0.126, 0xff3964],
  [ 4.85,  0.16, 0.156, 0.106, 0xffac31],
  [ 5.28, -0.07, 0.258, 0.112, 0x65acff],
] as const;
const PERIOD = 6.6;

const vertexShader = /* glsl */`
  uniform float elapsed;
  uniform float pointSize;
  attribute vec3 velocity;
  attribute vec3 sparkColor;
  attribute vec3 timing;
  varying vec4 tint;
  void main() {
    float lag = timing.y;
    float age = mod(elapsed - timing.x + 1.0, ${PERIOD}) - 1.0;
    float t = age - lag * 0.45;
    bool rocket = timing.z == 0.0;
    // The launch comet arrives at the shell centre at t=0. Each trail
    // samples its own head's history, independent of render frame rate.
    if (rocket ? (t < -0.80 || t > 0.0) : (t < 0.0 || age > timing.z)) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      gl_PointSize = 1.0;
      tint = vec4(0.0);
      return;
    }
    vec3 p = position;
    float light;
    if (rocket) {
      p += vec3(0.035, 0.20 - 0.18 * t, 0.0) * t;
      light = smoothstep(0.015, 0.11, p.y);
    } else {
      p += velocity * (1.0 - exp(-2.7 * t));
      p.y -= 0.033 * t * t;
      float fade = smoothstep(0.46, 1.0, age / timing.z);
      float glitter = 0.5 + 0.5 * sin(33.0 * age + 119.0 * timing.z);
      light = (1.0 - fade) * (1.0 - 0.68 * fade * glitter);
    }
    // Lock bearings to the sky, not the viewport. Depth testing places
    // the sparks behind every mountain even as the camera descends.
    gl_Position = projectionMatrix * modelViewMatrix * vec4(normalize(p) * 970.0, 1.0);
    float head = 1.0 - smoothstep(0.0, 0.16, lag);
    gl_PointSize = pointSize * (0.72 + 0.34 * head) * (rocket ? 1.25 : 1.0);
    tint = vec4(mix(sparkColor, vec3(1.0), 0.038 * head),
                light * (0.92 * head + 0.62 * (1.0 - lag * lag)));
  }
`;

const fragmentShader = /* glsl */`
  varying vec4 tint;
  void main() {
    vec2 offset = gl_PointCoord * 2.0 - 1.0;
    float r2 = dot(offset, offset);
    float glow = 0.78 * exp(-22.0 * r2) + 0.22 * exp(-3.8 * r2);
    gl_FragColor = vec4(tint.rgb, tint.a * glow);
    #include <colorspace_fragment>
  }
`;

/** One additive draw for the entire repeating show. Only the clock, point
 *  scale and camera origin change at render time. */
export function createFireworks(mobile: boolean) {
  const rng = makeSceneryRng(2027);
  const positions: number[] = [], velocities: number[] = [], colors: number[] = [], timing: number[] = [];
  const sparks = mobile ? 35 : 54;
  const samples = mobile ? 10 : 15;
  for (const [start, bearing, elevation, radius, color] of SHOW) {
    for (let i = 0; i <= sparks; i++) {
      const rocket = i === sparks;
      const inner = i % 4 === 0;
      const tint = new THREE.Color(rocket || inner ? 0xffdb75 : color);
      const angle = Math.PI * 2 * (i + 0.54 * rng()) / sparks;
      const speed = radius * (inner ? 0.34 + rng() * 0.31 : 0.77 + rng() * 0.28);
      const lifetime = rocket ? 0 : 1.08 + rng() * 0.80;
      const depth = (rng() - 0.5) * radius;
      const count = rocket ? 38 : samples;
      for (let j = 0; j < count; j++) {
        positions.push(Math.sin(bearing), Math.tan(elevation), -Math.cos(bearing));
        velocities.push(speed * Math.cos(angle), speed * Math.sin(angle), depth);
        colors.push(tint.r, tint.g, tint.b);
        timing.push(start, j / count, lifetime);
      }
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('velocity', new THREE.Float32BufferAttribute(velocities, 3));
  geometry.setAttribute('sparkColor', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setAttribute('timing', new THREE.Float32BufferAttribute(timing, 3));
  const elapsed = { value: 0 };
  const pointSize = { value: 8 };
  const material = new THREE.ShaderMaterial({
    name: 'NewYearFireworks', uniforms: { elapsed, pointSize }, vertexShader, fragmentShader,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
  const object = new THREE.Points(geometry, material);
  object.name = 'NewYearFireworks';
  object.frustumCulled = false; // Positions are directions, not world coordinates.
  object.renderOrder = -1;
  const size = new THREE.Vector2();
  object.onBeforeRender = renderer => {
    pointSize.value = Math.max(5, renderer.getDrawingBufferSize(size).y * 0.012);
  };
  function update(seconds: number, camera: THREE.Camera): void {
    elapsed.value = seconds % PERIOD;
    object.position.copy(camera.position);
  }
  return { object, update };
}
