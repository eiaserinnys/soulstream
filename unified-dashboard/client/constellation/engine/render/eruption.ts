import { createProgram, screenQuad, type Program, type UniformFrame } from "../gl";
import { BEAM_RANGE, DISC_FRAGMENT, DISC_VERTEX, PLASMA_FRAGMENT } from "../glsl";
import { SPAN, TAU, add, mul } from "../math";
import type { SceneFrame } from "../scene";
import type { MatterCloud } from "./galaxy";

const AZ_BINS = 1024;
const RAD_BINS = 96;

export interface Eruption {
  draw(frame: SceneFrame, uniforms: UniformFrame): void;
  dispose(): void;
}

export function createEruption(gl: WebGL2RenderingContext, matter: MatterCloud[]): Eruption {
  const disc: Program = createProgram(gl, DISC_FRAGMENT, DISC_VERTEX);
  const plasma: Program = createProgram(gl, PLASMA_FRAGMENT);
  const map = gl.createTexture();
  const depth = new Float32Array(AZ_BINS * RAD_BINS);
  const bytes = new Uint8Array(depth.length);
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, map);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R8, AZ_BINS, RAD_BINS);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);

  const armOpacity = (center: number[], time: number) => {
    depth.fill(0);
    for (const cloud of matter) {
      const { angle, r, y, width, weight } = cloud;
      const dy = (y - center[1]!) / width;
      if (Math.abs(dy) > 2.5) continue;
      const omega = 0.0112 / (0.17 + r * r);
      const a = angle + time * omega;
      const x = r * Math.cos(a) - center[0]!;
      const z = r * Math.sin(a) - center[2]!;
      const d = Math.hypot(x, z);
      const row = Math.floor((RAD_BINS * d) / (BEAM_RANGE * SPAN));
      if (row >= RAD_BINS || d < width * 1.5) continue;
      const k = AZ_BINS / TAU;
      const mid = AZ_BINS * 0.5 + k * Math.atan2(z, x);
      const half = Math.max(1, (k * width) / d);
      const strength = weight * Math.exp(-0.65 * dy * dy);
      for (let j = Math.ceil(mid - half); j <= mid + half; j++) depth[row * AZ_BINS + (j & (AZ_BINS - 1))] += strength * (1 - ((j - mid) / half) ** 2) ** 2;
    }
    for (let j = 0; j < depth.length; j++) {
      if (j >= AZ_BINS) depth[j]! += depth[j - AZ_BINS]!;
      bytes[j] = Math.round(255 * Math.exp(-0.105 * depth[j]!));
    }
    gl.activeTexture(gl.TEXTURE4);
    gl.bindTexture(gl.TEXTURE_2D, map);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, AZ_BINS, RAD_BINS, gl.RED, gl.UNSIGNED_BYTE, bytes);
    gl.activeTexture(gl.TEXTURE0);
  };

  return {
    draw(frame, uniforms) {
      const event = frame.event;
      if (!event || frame.reduced || event.u <= 0) return;
      const center = frame.world[event.index]!;
      const bodies: number[] = [];
      for (let i = 0; i < frame.world.length; i++) {
        if (i === event.index) continue;
        bodies.push(...mul(add(frame.world[i]!, mul(center, -1)), 1 / SPAN), 0.064);
      }
      armOpacity(center, frame.time);
      const setup = (program: Program) => {
        const loc = program.use(uniforms);
        gl.uniform3fv(loc.burstPos!, center);
        gl.uniform1f(loc.phase!, event.u);
        gl.uniform1f(loc.kind!, ["birth", "run", "death"].indexOf(event.kind));
        return loc;
      };
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      const loc = setup(disc);
      gl.uniform1i(loc.extinction!, 4);
      gl.uniform1i(loc.count!, bodies.length / 4);
      gl.uniform4fv(loc["blockers[0]"]!, bodies);
      gl.drawArrays(gl.TRIANGLE_FAN, 0, 194);
      setup(plasma);
      screenQuad(gl);
    },
    dispose() {
      disc.dispose();
      plasma.dispose();
      gl.deleteTexture(map);
    },
  };
}
