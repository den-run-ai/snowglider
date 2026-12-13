// Twilight is confined to the existing skybox. Both curtains are functions of
// world azimuth and elevation, so the lights stay behind the mountains even in
// full orbit. No extra passes, textures, scene objects or random draws.
export const AURORA_GLSL = /* glsl */`
  uniform float aurora;
  uniform float auroraTime;

  // A fixed star field on a stereographic disc (no longitude seam or polar pinch).
  float stars(vec3 dir) {
    vec2 uv = 57.0 * dir.xz / (1.0 + dir.y);
    vec3 seed = fract(floor(uv).xyx * vec3(0.1031, 0.1137, 0.0973));
    seed += dot(seed, seed.yzx + 19.19);
    vec3 star = fract((seed.xxy + seed.yzz) * seed.zyx);
    vec2 d = fract(uv) - (0.15 + 0.7 * star.xy);
    return smoothstep(0.82, 1.0, star.z) * exp(-260.0 * dot(d, d));
  }

  // Periodic value noise along the curtain. Sample the two neighbouring
  // filaments together, wrapping the cell index at the full turn.
  float filaments(float turns, float count) {
    float x = turns * count;
    vec2 i = mod(floor(x) + vec2(0.0, 1.0), count);
    vec2 n = fract(i * 0.1031);
    n *= n + 33.33;
    n = fract(n * (n + n));
    return mix(n.x, n.y, smoothstep(0.0, 1.0, fract(x)));
  }

  vec3 curtain(float az, float h, float t, float base) {
    // Fold the luminous hem on several scales. The higher rays lean slightly
    // together but travel along the folds at a different rate.
    float a = az + 0.075 * h + 0.10 * sin(6.0 * az + t) + 0.032 * sin(15.0 * az - 2.0 * t);
    float edge = base + 0.063 * sin(3.0 * a - t)
                      + 0.039 * sin(7.0 * a + 2.0 * t)
                      + 0.012 * sin(17.0 * a - 3.0 * t)
                      + 0.004 * sin(39.0 * a + t);
    float u = (az + 0.07 * h + 0.025 * sin(9.0 * az + t) - 0.08 * t) / (2.0 * pi);
    float rays = 0.45 * filaments(u, 423.0) + 0.55 * filaments(u, 1431.0);
    float fold = 0.5 + 0.5 * sin(9.0 * a + t + 1.4 * sin(4.0 * a - t));
    float y = h - edge;
    float tail = max(y, 0.0) / (0.094 + 0.15 * fold);
    float veil = smoothstep(-0.031, 0.016, y) * exp(-1.3 * tail);
    vec3 tint = mix(vec3(0.12, 1.0, 0.54), vec3(0.70, 0.22, 1.02), smoothstep(0.0, 0.94, tail));
    vec3 glow = vec3(0.025, 0.16, 0.17) * exp(-abs(y) * 12.0);
    return (glow + tint * veil * (0.30 + 0.70 * rays)) * (0.38 + 0.62 * fold);
  }

  vec3 eveningSky(vec3 dir) {
    float h = dir.y;
    vec3 sky = vec3(0.015, 0.029, 0.104) + vec3(0.19, 0.20, 0.31) * exp(-6.5 * h);
    sky += vec3(0.62, 0.76, 1.0) * stars(dir);
    if (h < 0.85) {
      float az = atan(dir.x, -dir.z);
      vec3 light = curtain(az, h, auroraTime, 0.218)
                 + vec3(0.69, 0.38, 0.80) * curtain(az + 1.65, h, -auroraTime, 0.36);
      sky += light * (1.0 - smoothstep(0.60, 0.85, h));
    }
    return sky;
  }
`;
