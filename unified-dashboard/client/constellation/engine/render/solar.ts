import { createMesh, createProgram, type Mesh, type UniformFrame } from "../gl";
import { SOLAR_FRAGMENT, SOLAR_VERTEX } from "../glsl";
import { TAU, add, blend, clamp, dot, ease, mix, mul, unit } from "../math";
import { PALETTE, tintFor, type SceneFrame } from "../scene";
import { sessionPositions } from "../systems";
import { lensProject, rayActivation, SHADOW_START } from "../lens";

export interface Circles {
  data: Float32Array;
  count: number;
}

type Segment = [number, number];

export interface Solar {
  circles: Circles;
  prepare(frame: SceneFrame): void;
  draw(frame: SceneFrame, uniforms: UniformFrame, side: number): void;
  dispose(): void;
}

export function createSolar(gl: WebGL2RenderingContext): Solar {
  const program = createProgram(gl, SOLAR_FRAGMENT, SOLAR_VERTEX);
  const mesh: Mesh = createMesh(gl, 12);
  const indices = gl.createBuffer();
  let layout: Segment[] = [];
  let indexCount = 0;
  let sprites: number[] = [];
  let first = 0;
  let count = 0;

  const spinAngle = (frame: SceneFrame, i: number) =>
    frame.systems[i]!.model.system.state === "run" && !frame.reduced ? i * 1.37 + frame.time * (0.26 + 0.021 * (i % 5)) : 0;

  const circles: Circles = { data: new Float32Array(24 * 4), count: 0 };
  const point = [0, 0, 0];
  let cutoff = 0;

  function collect(frame: SceneFrame, position: number[], radius: number, strength: number) {
    const { lens, width, height, dpr } = frame;
    const [x, y] = lensProject(lens, position);
    if (x! < 0 || y! < 0 || x! > width || y! > height || strength <= 0) return;
    if (Math.hypot(x! - lens.x, y! - lens.y) < SHADOW_START * lens.unit) return;
    const r = radius * 1.5 * dpr;
    const { data, count } = circles;
    let i = count * 4;
    while (i > 0 && data[i - 2]! * data[i - 1]! < r * strength) i -= 4;
    if (count * 4 === data.length) {
      const last = data[data.length - 2]! * data[data.length - 1]!;
      cutoff = Math.max(cutoff, Math.min(last, r * strength));
      if (i === data.length) return;
    }
    data.copyWithin(i + 4, i, count * 4);
    data[i] = x! * dpr;
    data[i + 1] = (height - y!) * dpr;
    data[i + 2] = r;
    data[i + 3] = strength;
    circles.count = Math.min(count + 1, data.length / 4);
  }

  function prepare(frame: SceneFrame) {
    circles.count = 0;
    cutoff = 0;
    const shadows = rayActivation(frame.lens) > 0;
    const lines: number[] = [];
    sprites = [];
    const segments: Segment[] = [];
    const loop = (vertices: number[][], col: number[], front: boolean) => {
      segments.push([lines.length / 12, vertices.length]);
      for (const v of vertices) lines.push(...v, front ? -1 : 1, ...col, 0, 0, 0, 0, 0);
    };
    for (let i = 0; i < frame.systems.length; i++) {
      const system = frame.systems[i]!;
      const c = system.model.system;
      const base = frame.world[i]!;
      const active = i === frame.selected;
      const z = frame.points[i]![2]!;
      const { starStrength, starGlow, largeLevel } = system;
      const fx = frame.event?.index === i ? frame.event : null;
      const ignite = fx?.kind === "run" ? fx : null;
      const progress = ignite ? ease(ignite.u * 1.65) : 1;
      const visibility = fx?.kind === "birth" ? ease((fx.u - 0.26) * 5) : fx?.kind === "death" ? ease((0.9 - fx.u) * 2) : 1;
      const strength = starStrength * visibility;
      const color = mul(ignite ? mix(PALETTE[ignite.oldState!], PALETTE[c.state], progress) : PALETTE[c.state], strength);
      if (z <= 0) continue;
      if (shadows) collect(frame, frame.points[i]!, .065 * clamp(.237 * frame.focal / z, 48, 560) / 2, strength);
      const spin = spinAngle(frame, i);
      const phase = ignite ? spin - (1 - progress) * (ignite.phase % TAU) : spin;
      sprites.push(...base, active ? -0.237 : 0.237, ...mul(color, blend(1.14, 2.1, starGlow)), 1, phase, visibility, 0, 0.065);
      const bodies = sessionPositions(system.model, base, frame.time);
      for (let n = 0; n < system.model.flat.length; n++) {
        const node = system.model.flat[n]!;
        const s = node.session;
        const j = node.index;
        const { path, parent, ring, size, phase: nodePhase } = node;
        const basePos = parent ? bodies[parent.index]! : base;
        const pos = bodies[j]!;
        if (shadows) {
          for (let k = 0; k < 3; k++) point[k] = pos[k]! - frame.eye[k]!;
          const depth = -dot(point, frame.basis[2]!);
          if (depth > 0) {
            const x = frame.centerOffsetX + frame.focal * dot(point, frame.basis[0]!) / depth;
            point[1] = frame.originY - frame.focal * dot(point, frame.basis[1]!) / depth;
            point[0] = x;
            point[2] = depth;
            collect(frame, point, .39 * clamp(size * frame.focal / depth, 5, 144) / 2, strength);
          }
        }
        const { litLevel, orbitLevel } = system.nodes[n]!;
        const intensity = blend(0.084, 0.163, largeLevel) * orbitLevel / Math.max(1, system.model.roots.length * 0.16);
        if (node.drawRing && intensity > 0) loop(ring.map((v) => add(basePos, v)), mul(parent ? mul([0.76, 0.86, 0.95], strength) : color, intensity), active);
        const previous = ignite ? ignite.statuses[j]! : s.status;
        const running = blend(Number(previous === "running"), Number(s.status === "running"), progress);
        const tint = ignite ? mix(tintFor(previous), tintFor(s.status), progress) : tintFor(s.status);
        if (running > 0) {
          segments.push([lines.length / 12, 31]);
          for (let m = 0; m <= 30; m++) lines.push(...add(basePos, path(frame.time * node.speed + nodePhase - 0.022 * m)), active ? -1 : 1, ...mul(tint, strength * running * 1.3 * (1 - m / 30) ** 2), 0, 0, 0, 0, 0);
        }
        sprites.push(...pos, active ? -size : size, ...mul(tint, strength * blend(1.75, 1, largeLevel)), 2 + running, ...unit(add(base, mul(pos, -1))), litLevel);
      }
    }
    for (let i = 0; i < circles.count * 4; i += 4) {
      const data = circles.data;
      const score = data[i + 2]! * data[i + 3]!;
      if (cutoff > 0) data[i + 3] = data[i + 3]! * ease((score / cutoff - 1) / .025);
      data[i + 2] = Math.max(3 * frame.dpr, data[i + 2]!);
    }
    const basisZ = frame.basis[2]!;
    const back = mul(basisZ, -1);
    const depth = (k: number) => dot(sprites.slice(k * 12, k * 12 + 3), back);
    const order = Array.from({ length: sprites.length / 12 }, (_, k) => k).sort((a, b) => depth(b) - depth(a));
    sprites = order.flatMap((k) => sprites.slice(k * 12, k * 12 + 12));
    first = lines.length / 12;
    count = sprites.length / 12;
    mesh.bind(lines.concat(sprites));
    if (segments.length === layout.length && segments.every(([start, length], i) =>
      start === layout[i]![0] && length === layout[i]![1])) return;
    layout = segments;
    indexCount = segments.length ? first + segments.length - 1 : 0;
    if (!indexCount) return;
    const elements = new Uint32Array(indexCount);
    let cursor = 0;
    for (const [start, length] of segments) {
      if (cursor) elements[cursor++] = 0xffffffff;
      for (let i = 0; i < length; i++) elements[cursor++] = start + i;
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indices);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, elements, gl.STATIC_DRAW);
  }

  return {
    circles,
    prepare,
    draw(frame, uniforms, side) {
      const loc = program.use(uniforms);
      gl.uniform1f(loc.bhZ!, frame.lens.z > 0 ? frame.lens.z : 1e6);
      gl.uniform1f(loc.side!, side);
      mesh.bind();
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      if (indexCount) gl.drawElements(gl.LINE_STRIP, indexCount, gl.UNSIGNED_INT, 0);
      gl.drawArrays(gl.POINTS, first, count);
      gl.bindVertexArray(null);
    },
    dispose() {
      program.dispose();
      gl.deleteBuffer(indices);
      mesh.dispose();
    },
  };
}
