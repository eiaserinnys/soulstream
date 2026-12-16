import { HEADER, QUAD_VERTEX } from "./glsl";

export interface UniformFrame {
  cssWidth: number;
  cssHeight: number;
  pixelWidth: number;
  pixelHeight: number;
  dpr: number;
  originY: number;
  centerOffsetX: number;
  basis: number[][];
  eye: number[];
  time: number;
  focal: number;
  haze: number;
}

export type Uniforms = Record<string, WebGLUniformLocation>;

const fragmentPrefix = "out vec4 outColor;\n";

export class Program {
  readonly uniforms: Uniforms;

  constructor(
    private readonly gl: WebGL2RenderingContext,
    readonly raw: WebGLProgram,
    uniforms: Uniforms,
  ) {
    this.uniforms = uniforms;
  }

  dispose(): void {
    this.gl.deleteProgram(this.raw);
  }

  use(frame: UniformFrame): Uniforms {
    const gl = this.gl;
    const o = this.uniforms;
    gl.useProgram(this.raw);
    if (o.haze) gl.uniform1f(o.haze, frame.haze);
    if (o.basis) gl.uniformMatrix3fv(o.basis, false, frame.basis.flat());
    if (o.shiftY) gl.uniform1f(o.shiftY, 1 - (2 * frame.originY) / frame.cssHeight);
    if (o.shift) gl.uniform1f(o.shift, (2 * frame.centerOffsetX) / frame.cssWidth - 1);
    if (o.grainMap) gl.uniform1i(o.grainMap, 3);
    if (o.eye) gl.uniform3fv(o.eye, frame.eye);
    if (o.res) gl.uniform2f(o.res, frame.pixelWidth, frame.pixelHeight);
    if (o.time) gl.uniform1f(o.time, frame.time);
    if (o.F) gl.uniform1f(o.F, frame.focal * frame.dpr);
    if (o.density) gl.uniform1f(o.density, frame.dpr);
    if (o.field) gl.uniform1i(o.field, 1);
    return o;
  }
}

export type Preparation = Generator<void, void>[];

const batches = new WeakMap<WebGL2RenderingContext, Program[]>();

export function collectPrograms<T>(gl: WebGL2RenderingContext, programs: Program[], build: () => T): T {
  batches.set(gl, programs);
  try {
    return build();
  } finally {
    batches.delete(gl);
  }
}

export function createProgram(
  gl: WebGL2RenderingContext,
  fragment: string,
  vertex: string = QUAD_VERTEX,
): Program {
  const program = gl.createProgram();
  if (!program) throw new Error("program");
  for (const [type, source] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragmentPrefix + fragment],
  ] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error("shader");
    gl.shaderSource(shader, HEADER + source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  const result = new Program(gl, program, {});
  const batch = batches.get(gl);
  if (batch) batch.push(result);
  else finishProgram(gl, result);
  return result;
}

export function finishProgram(gl: WebGL2RenderingContext, { raw: program, uniforms }: Program): void {
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    for (const shader of gl.getAttachedShaders(program) ?? []) {
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
    }
    throw new Error(gl.getProgramInfoLog(program) ?? "link");
  }
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  for (let i = 0; i < count; i++) {
    const name = gl.getActiveUniform(program, i)?.name;
    if (!name) continue;
    const location = gl.getUniformLocation(program, name);
    if (location) uniforms[name] = location;
  }
}

export interface Mesh {
  bind(data?: number[]): void;
  dispose(): void;
}

export function createMesh(gl: WebGL2RenderingContext, stride: number): Mesh {
  const vao = gl.createVertexArray();
  const buffer = gl.createBuffer();
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  for (let i = 0; i < stride / 4; i++) {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, 4, gl.FLOAT, false, stride * 4, i * 16);
  }
  gl.bindVertexArray(null);
  return {
    bind(data?: number[]) {
      gl.bindVertexArray(vao);
      if (data) {
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW);
      }
    },
    dispose() {
      gl.deleteVertexArray(vao);
      gl.deleteBuffer(buffer);
    },
  };
}

export interface RenderTarget {
  width: number;
  height: number;
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

export function createTarget(gl: WebGL2RenderingContext, width: number, height: number, hdr: boolean): RenderTarget | null {
  const tex = gl.createTexture();
  const fbo = gl.createFramebuffer();
  if (!tex || !fbo) return null;
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, wrap, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.texImage2D(gl.TEXTURE_2D, 0, hdr ? gl.RGBA16F : gl.RGBA8, width, height, 0, gl.RGBA, hdr ? gl.HALF_FLOAT : gl.UNSIGNED_BYTE, null);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (!complete) {
    gl.deleteTexture(tex);
    gl.deleteFramebuffer(fbo);
    return null;
  }
  return { width, height, tex, fbo };
}

export function target(gl: WebGL2RenderingContext, dest: RenderTarget | null, source?: RenderTarget | null): void {
  gl.bindFramebuffer(gl.FRAMEBUFFER, dest ? dest.fbo : null);
  gl.viewport(0, 0, dest ? dest.width : gl.drawingBufferWidth, dest ? dest.height : gl.drawingBufferHeight);
  gl.bindTexture(gl.TEXTURE_2D, source ? source.tex : null);
}

export const screenQuad = (gl: WebGL2RenderingContext) => gl.drawArrays(gl.TRIANGLES, 0, 3);

export function* buildNoiseTexture(gl: WebGL2RenderingContext, random: () => number): Generator<void, WebGLTexture | null> {
  const data = new Uint8Array(64 ** 3);
  for (let i = 0; i < data.length; i++) {
    if (i % 8192 === 0) yield;
    data[i] = random() * 256;
  }
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_3D, tex);
  gl.texImage3D(gl.TEXTURE_3D, 0, gl.R8, 64, 64, 64, 0, gl.RED, gl.UNSIGNED_BYTE, data);
  gl.generateMipmap(gl.TEXTURE_3D);
  gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.activeTexture(gl.TEXTURE0);
  return tex;
}

export function buildGrainTexture(gl: WebGL2RenderingContext, generate: Program, frame: UniformFrame, size = 1024): WebGLTexture | null {
  const fbo = gl.createFramebuffer();
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texStorage2D(gl.TEXTURE_2D, 11, gl.RGBA8, size, size);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  for (const edge of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, edge, gl.REPEAT);
  const ext = gl.getExtension("EXT_texture_filter_anisotropic");
  if (ext) gl.texParameterf(gl.TEXTURE_2D, ext.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(4, gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
  gl.viewport(0, 0, size, size);
  generate.use(frame);
  screenQuad(gl);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.deleteFramebuffer(fbo);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.activeTexture(gl.TEXTURE0);
  return tex;
}
