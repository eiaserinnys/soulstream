import { buildGrainTexture, buildNoiseTexture, collectPrograms, finishProgram, type Preparation, type Program, createProgram, type UniformFrame } from "./gl";
import { GRAIN_FRAGMENT } from "./glsl";
import { ZERO } from "./math";
import { SeededRandom } from "./random";
import type { SceneFrame } from "./scene";
import { createBlackHole } from "./render/blackhole";
import { createDistant } from "./render/distant";
import { createEruption } from "./render/eruption";
import { createGalaxy } from "./render/galaxy";
import { createPost } from "./render/post";
import { createSolar } from "./render/solar";
import { createStardust } from "./render/stardust";

const pendingLoss = new WeakMap<HTMLCanvasElement, number>();

export class ConstellationRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly canvas: HTMLCanvasElement;
  private readonly post;
  private readonly distant;
  private readonly galaxy;
  private readonly solar;
  private readonly dust;
  private readonly hole;
  private readonly eruption;
  private readonly jobs: Preparation = [];
  private readonly programs: Program[] = [];
  private grainProgram: Program | null;
  private timer = 0;
  private poll = 0;
  private noise: WebGLTexture | null = null;
  private grain: WebGLTexture | null = null;
  private width = 0;
  private height = 0;
  dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    const pending = pendingLoss.get(canvas);
    if (pending !== undefined) {
      window.clearTimeout(pending);
      pendingLoss.delete(canvas);
    }
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) throw new Error("WebGL 2 unavailable");
    this.gl = gl;
    this.canvas = canvas;
    const random = new SeededRandom();
    this.jobs.push(this.generateNoise(random));
    const layers = collectPrograms(gl, this.programs, () => {
      const post = createPost(gl);
      const grainProgram = createProgram(gl, GRAIN_FRAGMENT);
      const distant = createDistant(gl, this.jobs, random);
      const galaxy = createGalaxy(gl, this.jobs, random, distant);
      const solar = createSolar(gl);
      const dust = createStardust(gl, this.jobs, random);
      const hole = createBlackHole(gl);
      const eruption = createEruption(gl, galaxy.matter);
      return { post, grainProgram, distant, galaxy, solar, dust, hole, eruption };
    });
    this.post = layers.post;
    this.grainProgram = layers.grainProgram;
    this.distant = layers.distant;
    this.galaxy = layers.galaxy;
    this.solar = layers.solar;
    this.dust = layers.dust;
    this.hole = layers.hole;
    this.eruption = layers.eruption;
  }

  private *generateNoise(random: SeededRandom) {
    this.noise = yield* buildNoiseTexture(this.gl, () => random.next());
  }

  prepare(ready: () => void, fail: (error: unknown) => void, budget = 8): void {
    const gl = this.gl;
    const parallel = gl.getExtension("KHR_parallel_shader_compile");
    const advance = () => {
      try {
        const deadline = performance.now() + budget;
        while (this.jobs.length) {
          if (this.jobs[0]!.next().done) this.jobs.shift();
          if (performance.now() >= deadline) {
            this.timer = window.setTimeout(advance, 0);
            return;
          }
        }
        if (parallel && this.programs.some(({ raw }) => !gl.getProgramParameter(raw, parallel.COMPLETION_STATUS_KHR))) {
          this.poll = requestAnimationFrame(advance);
          return;
        }
        for (const program of this.programs) finishProgram(gl, program);
        this.programs.length = 0;
        this.buildGrain();
        ready();
      } catch (error) {
        fail(error);
      }
    };
    advance();
  }

  private buildGrain(): void {
    const buildFrame = this.uniforms({
      width: 1024,
      height: 1024,
      dpr: 1,
      time: 0,
      basis: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      eye: ZERO,
      focal: 1,
      baseFocal: 1,
      distance: 1,
      originY: 512,
      centerOffsetX: 512,
      world: [],
      points: [],
      systems: [],
      selected: -1,
      hover: -1,
      planet: -1,
      hotMoon: -1,
      lens: { x: 0, y: 0, z: 0, unit: 1, fullUnit: 1 },
      travel: ZERO,
      warpSpeed: 0,
      hudPulse: 0,
      event: null,
      reduced: false,
      haze: 1,
    });
    this.grain = buildGrainTexture(this.gl, this.grainProgram!, buildFrame);
    this.grainProgram!.dispose();
    this.grainProgram = null;
  }

  resize(width: number, height: number): void {
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    this.dpr = this.post.resize(width, height);
  }

  draw(frame: SceneFrame): void {
    const gl = this.gl;
    const uniforms = this.uniforms(frame);
    this.galaxy.draw(frame, uniforms, this.post.scene!);
    this.solar.prepare(frame);
    const strength = this.post.shadow(frame, uniforms, this.solar.circles);
    this.solar.draw(frame, uniforms, 1);
    this.dust.draw(frame, uniforms, 1);
    this.eruption.draw(frame, uniforms);
    this.hole.draw(frame, uniforms, this.post.lensed!, this.post.scene!);
    this.solar.draw(frame, uniforms, -1);
    this.dust.draw(frame, uniforms, -1);
    this.post.draw(frame, uniforms, strength);
    gl.bindVertexArray(null);
  }

  dispose(fence: WebGLSync | null = null): void {
    const gl = this.gl;
    window.clearTimeout(this.timer);
    cancelAnimationFrame(this.poll);
    this.jobs.length = 0;
    this.grainProgram?.dispose();
    if (fence) gl.deleteSync(fence);
    this.eruption.dispose();
    this.hole.dispose();
    this.dust.dispose();
    this.solar.dispose();
    this.galaxy.dispose();
    this.distant.dispose();
    this.post.dispose();
    if (this.noise) gl.deleteTexture(this.noise);
    if (this.grain) gl.deleteTexture(this.grain);
    this.noise = null;
    this.grain = null;
    const timer = window.setTimeout(() => {
      pendingLoss.delete(this.canvas);
      if (!gl.isContextLost()) gl.getExtension("WEBGL_lose_context")?.loseContext();
    }, 0);
    pendingLoss.set(this.canvas, timer);
  }

  private uniforms(frame: SceneFrame): UniformFrame {
    return {
      cssWidth: frame.width,
      cssHeight: frame.height,
      pixelWidth: this.gl.drawingBufferWidth,
      pixelHeight: this.gl.drawingBufferHeight,
      dpr: frame.dpr,
      originY: frame.originY,
      centerOffsetX: frame.centerOffsetX,
      basis: frame.basis,
      eye: frame.eye,
      time: frame.time,
      focal: frame.focal,
      haze: frame.haze,
    };
  }
}
