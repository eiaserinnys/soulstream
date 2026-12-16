import {
  createMesh,
  createProgram,
  screenQuad,
  target,
  type Mesh,
  type RenderTarget,
  type Preparation, type UniformFrame,
} from "../gl";
import { CLOUD_FRAGMENT, CLOUD_VERTEX, SKY_FRAGMENT, WARP_FRAGMENT, WARP_VERTEX } from "../glsl";
import { SPAN, TAU, mix, mul } from "../math";
import type { SeededRandom } from "../random";
import type { SceneFrame } from "../scene";
import type { DistantGalaxies } from "./distant";

export interface MatterCloud {
  angle: number;
  r: number;
  y: number;
  width: number;
  weight: number;
}

export interface Galaxy {
  matter: MatterCloud[];
  starCount: number;
  draw(frame: SceneFrame, uniforms: UniformFrame, scene: RenderTarget): void;
  dispose(): void;
}

export function createGalaxy(gl: WebGL2RenderingContext, jobs: Preparation, random: SeededRandom, distant: DistantGalaxies): Galaxy {
  const sky = createProgram(gl, SKY_FRAGMENT);
  const cloud = createProgram(gl, CLOUD_FRAGMENT, CLOUD_VERTEX);
  const warp = createProgram(gl, WARP_FRAGMENT, WARP_VERTEX);
  const particles: Mesh = createMesh(gl, 8);
  const trails: Mesh = createMesh(gl, 8);
  const matter: MatterCloud[] = [];
  let starCount = 0;
  let total = 0;
  let trailCount = 0;
  jobs.push((function* () {
    const data: number[] = [];
    const emit = (a: number, r: number, y: number, size: number, color: number[], k: number, mode: number) => {
      if (mode === 3 || (mode === 2 && data.length % 32 === 0)) {
        matter.push({ angle: a, r: r * SPAN, y: y * SPAN, width: size * SPAN * 0.39, weight: mode === 3 ? k * 1.6 : Math.min(0.16, k * 4) });
      }
      data.push(a, mode ? r * SPAN : r, mode ? y * SPAN : y, mode > 1 ? size * SPAN : size, ...mul(color, k), mode);
    };
    const gold = [1, 0.76, 0.48];
    const blue = [0.42, 0.58, 0.8];
    const rose = [0.72, 0.28, 0.18];
    const spectrum = [
      [0.7, 0.82, 0.98],
      [0.95, 0.96, 1],
      [1, 0.93, 0.82],
      [0.95, 0.76, 0.54],
      [0.84, 0.52, 0.34],
    ];
    const arm = (r: number, i: number) => ((i % 4) * Math.PI) / 2 + 2.35 * Math.log(r + 0.065) + 0.1 * Math.sin(16 * r + (i % 4)) + 0.24;
    for (let i = 0; i < 44000; i++) {
      if (i % 512 === 0) yield;
      const y = random.next() * 2 - 1;
      const a = random.next() * TAU;
      const r = Math.sqrt(1 - y * y);
      emit(Math.cos(a) * r, y, Math.sin(a) * r, 1.35 + random.next() ** 6 * 3.2, spectrum[i % 4]!, 0.09 + 0.73 * random.next() ** 4, 0);
    }
    for (const [i, [x, y, z]] of distant.fieldStars.entries()) {
      if (i % 512 === 0) yield;
      emit(x!, y!, z!, 1.1 + random.next() ** 5 * 2.7, spectrum[Math.floor(random.next() * 4)]!, 0.036 + 0.58 * random.next() ** 4, 0);
    }
    const smoothRamp = (r: number) => Math.max(0.19, Math.min(1, (r - 0.07) * 2.1));
    function* gas(dust: boolean) {
      for (let i = 0; i < (dust ? 4400 : 7800); i++) {
        if (i % 512 === 0) yield;
        const r = 0.095 + random.next() * 1.23;
        const a = arm(r, i) + random.noise() * (0.13 + random.next() * 0.42) + (dust ? -0.225 : i % 5 === 0 ? 0.37 : 0);
        const f = Math.max(0.02, 1 - r * 0.73);
        const h = Math.sin(a * 3 + 9 * r) * 0.016;
        const c = mix(gold, blue, Math.max(0, Math.min(1, (r - 0.17) * 3.9)));
        if (dust) emit(a, r, h + random.noise() * 0.023, 0.029 + random.next() * 0.091, [1, 0, 0], 0.53 * f, 3);
        else {
          emit(a, r, h + random.noise() * 0.059, 0.042 + random.next() * 0.138, c, f * (0.005 + random.next() * 0.016) * smoothRamp(r), 2);
          if (i % 11 === 0 && r > 0.35) emit(a + 0.131, r, h + random.noise() * 0.03, 0.023 + random.next() * 0.074, rose, 0.055 * f, 2);
        }
      }
    }
    yield* gas(false);
    for (let i = 0; i < 860; i++) {
      const r = 0.06 + random.next() * 0.29;
      emit(random.next() * TAU, r, random.noise() * 0.24, 0.08 + random.next() * 0.21, gold, 0.009 * (1 - r * 2), 2);
    }
    for (let i = 0; i < 68; i++) {
      if (i % 8 === 0) yield;
      const shift = random.noise() * 0.42;
      const phase = random.next() * TAU;
      for (let j = 0; j < 128; j++) {
        const r = 0.16 + j * 0.008;
        emit(arm(r, i) + shift + 0.045 * Math.sin(33 * r + phase), r, 0.022 * Math.sin(19 * r + phase), 0.016 + random.next() * 0.024, i % 7 ? blue : rose, (i % 7 ? 0.021 : 0.011) * (1 - r * 0.7), 2);
      }
    }
    const clusters = Array.from({ length: 39 }, () => [random.next() * TAU, 0.68 + random.next() * 0.82, random.noise() * 0.56]);
    for (let i = 0; i < 84000; i++) {
      if (i % 512 === 0) yield;
      let r = 0.105 + random.next() ** 0.88 * 1.24;
      let a = arm(r, i) + random.noise() * (0.16 + random.next() ** 2 * 1.3);
      let y = random.noise() * 0.078 + 0.016 * Math.sin(a * 3 + 9 * r);
      if (i < 11000) {
        r = 0.045 + random.next() ** 1.4 * 0.31;
        a = random.next() * TAU;
        y = random.noise() * 0.245;
      }
      if (i >= 80000) {
        const [angle, radius, alt] = clusters[i % clusters.length]!;
        r = radius! + random.noise() * 0.038;
        a = angle! + random.noise() * 0.034;
        y = alt! + random.noise() * 0.035;
      }
      const col = r < 0.34 ? spectrum[2 + (i % 3)]! : spectrum[i % 9 < 6 ? i % 2 : i % 5]!;
      const brightness = (0.029 + random.next() ** 6 * 0.84) * Math.max(0.13, 1.04 - r * 0.57);
      emit(a, r, y, 1.23 + random.next() ** 5 * 2.35, col, brightness, 1);
    }
    starCount = data.length / 8;
    yield* gas(true);
    for (let i = 0; i < 1500; i++) emit(random.next() * TAU, 0.09 + random.next() * 0.89, random.noise() * 0.02, 0.032 + random.next() * 0.081, [1, 0, 0], 0.39, 3);
    const streaks: number[] = [];
    for (let i = 0; i < starCount; i += 5) {
      if (i % 5120 === 0) yield;
      if (data[8 * i + 7]! < 1.5 && data[8 * i + 5]! > 0.087) streaks.push(...data.slice(8 * i, 8 * i + 8));
    }
    total = data.length / 8;
    trailCount = streaks.length / 8;
    yield;
    trails.bind(streaks);
    gl.vertexAttribDivisor(0, 1);
    gl.vertexAttribDivisor(1, 1);
    particles.bind(data);
  })());
  return {
    matter,
    get starCount() { return starCount; },
    draw(frame, uniforms, scene) {
      target(gl, scene);
      gl.disable(gl.BLEND);
      sky.use(uniforms);
      screenQuad(gl);
      distant.draw(frame, uniforms);
      particles.bind();
      cloud.use(uniforms);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.drawArrays(gl.POINTS, 0, starCount);
      if (frame.warpSpeed > 0) {
        const loc = warp.use(uniforms);
        gl.uniform1f(loc.speed!, frame.warpSpeed);
        gl.uniform3fv(loc.velocity!, frame.travel);
        trails.bind();
        gl.drawArraysInstanced(gl.LINES, 0, 2, trailCount);
        particles.bind();
        cloud.use(uniforms);
      }
      gl.drawArrays(gl.POINTS, starCount, total - starCount);
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);
    },
    dispose() {
      sky.dispose();
      cloud.dispose();
      warp.dispose();
      particles.dispose();
      trails.dispose();
    },
  };
}
