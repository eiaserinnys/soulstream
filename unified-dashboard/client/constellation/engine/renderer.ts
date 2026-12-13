import { buildGrainTexture, buildNoiseTexture, createProgram, type UniformFrame } from "./gl";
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

export class ConstellationRenderer {
  readonly gl: WebGL2RenderingContext;
  private readonly post;
  private readonly distant;
  private readonly galaxy;
  private readonly solar;
  private readonly dust;
  private readonly hole;
  private readonly eruption;
  private width = 0;
  private height = 0;
  dpr = 1;

  constructor(canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { alpha: false, antialias: false });
    if (!gl) throw new Error("WebGL 2 unavailable");
    this.gl = gl;
    this.post = createPost(gl);
    const random = new SeededRandom();
    buildNoiseTexture(gl, () => random.next());
    const buildFrame = this.uniforms({
      width: 1024,
      height: 1024,
      dpr: 1,
      time: 0,
      basis: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
      eye: ZERO,
      focal: 1,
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
      lens: { x: 0, y: 0, z: 0, unit: 1 },
      travel: ZERO,
      warpSpeed: 0,
      hudPulse: 0,
      event: null,
      reduced: false,
      haze: 1,
    });
    buildGrainTexture(gl, createProgram(gl, GRAIN_FRAGMENT), buildFrame);
    this.distant = createDistant(gl, random);
    this.galaxy = createGalaxy(gl, random, this.distant);
    this.solar = createSolar(gl);
    this.dust = createStardust(gl, random);
    this.hole = createBlackHole(gl);
    this.eruption = createEruption(gl, this.galaxy.matter);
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
    this.solar.draw(frame, uniforms, 1);
    this.dust.draw(frame, uniforms, 1);
    this.eruption.draw(frame, uniforms);
    this.hole.draw(frame, uniforms, this.post.lensed!, this.post.scene!);
    this.solar.draw(frame, uniforms, -1);
    this.dust.draw(frame, uniforms, -1);
    this.post.draw(frame, uniforms);
    gl.bindVertexArray(null);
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
