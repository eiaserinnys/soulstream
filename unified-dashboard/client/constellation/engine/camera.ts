import { HORIZON } from "./glsl/blackhole";
import {
  INITIAL_Q,
  SPAN,
  TAU,
  ZERO,
  add,
  axis,
  clamp,
  dot,
  ease,
  hashText,
  mix,
  mul,
  orientation,
  product,
  rotate,
  slerp,
  unit,
  type Quat,
} from "./math";

type ViewBounds = Pick<CameraView, "width" | "height" | "leftEdge" | "rightEdge">;

function overviewScale(view: ViewBounds): number {
  return Math.min(view.width * 0.396, (view.rightEdge - view.leftEdge) * 0.421, (view.height - 112) * 0.448);
}

export function overviewUnit(view: ViewBounds): number {
  return overviewScale(view) * HORIZON / SPAN;
}

export interface CameraView {
  width: number;
  height: number;
  selected: number;
  pas?: boolean;
  world: number[][];
  reduced: boolean;
  now: number;
  leftEdge: number;
  rightEdge: number;
}

export interface CameraSnapshot {
  basis: number[][];
  eye: number[];
  focal: number;
  baseFocal: number;
  originY: number;
  centerOffsetX: number;
  distance: number;
  q: Quat;
  center: number[];
  travel: number[];
  warpSpeed: number;
  flight: { progress: number; from: number[] } | null;
}

interface Flight {
  start: number;
  cx: number;
  cy: number;
  from: number[];
  dist: number;
  q: Quat;
  to: Quat | null;
  progress: number;
  detail: boolean;
  rotDuration: number | null;
}

interface Pan {
  from: number;
  to: number;
  start: number;
}

const IDENTITY_BASIS = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

const IDENTITY_Q: Quat = [0, 0, 0, 1];
const DETAIL_ELEVATION = 0;

const JITTER_YAW_SIGMA = (5 * Math.PI) / 180;
const JITTER_YAW_LIMIT = (10 * Math.PI) / 180;
const JITTER_PITCH_SIGMA = (8 * Math.PI) / 180;
const JITTER_PITCH_LIMIT = (16 * Math.PI) / 180;
const JITTER_ROLL_SIGMA = (8 * Math.PI) / 180;
const JITTER_ROLL_LIMIT = (16 * Math.PI) / 180;

export interface CardJitter {
  yaw: number;
  pitch: number;
  roll: number;
}

const ZERO_JITTER: CardJitter = { yaw: 0, pitch: 0, roll: 0 };

function jitterSample(cardId: string, axisName: string, sigma: number, limit: number): number {
  const u1 = (hashText(`${cardId}|jitter-${axisName}-1`) + 0.5) / 4294967296;
  const u2 = (hashText(`${cardId}|jitter-${axisName}-2`) + 0.5) / 4294967296;
  const normal = Math.sqrt(-2 * Math.log(u1)) * Math.cos(TAU * u2);
  return clamp(normal * sigma, -limit, limit);
}

export function jitterFor(cardId: string): CardJitter {
  return {
    yaw: jitterSample(cardId, "yaw", JITTER_YAW_SIGMA, JITTER_YAW_LIMIT),
    pitch: jitterSample(cardId, "pitch", JITTER_PITCH_SIGMA, JITTER_PITCH_LIMIT),
    roll: jitterSample(cardId, "roll", JITTER_ROLL_SIGMA, JITTER_ROLL_LIMIT),
  };
}

export class Camera {
  q: Quat = INITIAL_Q;
  zoom = 1;
  zoomLimit = 5;
  pas = false;
  cardId: string | null = null;
  az = 0;
  el = -0.72;
  centerOffsetX: number | null = null;
  velocity: [number, number] = [0, 0];
  protectRoutes = 0;
  dirty = true;
  warpSpeed = 0;
  center: number[] = ZERO;
  travel: number[] = ZERO;
  distance = 0;
  focal = 0;
  baseFocal = 0;
  originY = 0;
  basis: number[][] = IDENTITY_BASIS;
  eye: number[] = ZERO;
  flight: Flight | null = null;
  private pan: Pan | null = null;
  private zoomGoal: number | null = null;
  private zoomSpeed = 0;
  private inputAt = 0;
  private returnQ: Quat | null = null;
  private detailReturnQ: Quat | null = null;
  private detailTurn: Quat = IDENTITY_Q;
  private detailIndex = -1;
  private turnGoal: [number, number] = [0, 0];
  private turnSpeed: [number, number] = [0, 0];
  private reduced = false;

  constructor() {
    this.az = 0;
    this.el = -0.72;
  }

  fly(reset = false, detail = false): void {
    let to: Quat | null = reset ? INITIAL_Q : null;
    if (reset) {
      this.returnQ = null;
      this.detailReturnQ = null;
      this.detailTurn = IDENTITY_Q;
      this.detailIndex = -1;
    } else if (detail) {
      if (this.detailIndex < 0) {
        this.detailReturnQ = this.returnQ ?? this.q;
        this.returnQ = null;
      }
      this.detailTurn = IDENTITY_Q;
      to = null;
    } else if (this.pas) {
      if (this.detailIndex >= 0) {
        this.returnQ = this.detailReturnQ ?? this.returnQ ?? this.q;
        this.detailReturnQ = null;
        this.detailTurn = IDENTITY_Q;
        this.detailIndex = -1;
      } else {
        this.returnQ ??= this.q;
      }
      to = this.orientation(Math.atan2(this.basis[2]![0]!, this.basis[2]![2]!), -16 * Math.PI / 180, -0.092);
    } else if (this.detailIndex >= 0) {
      to = this.detailReturnQ ?? INITIAL_Q;
      this.detailReturnQ = null;
      this.detailTurn = IDENTITY_Q;
      this.detailIndex = -1;
    } else if (this.returnQ) {
      to = this.returnQ;
      this.returnQ = null;
    }
    const goal = to && Math.sign(dot(this.q, to) || 1) < 0 ? mul(to, -1) as Quat : to;
    this.pan = null;
    this.flight = {
      start: performance.now(),
      cx: this.centerOffsetX ?? 0,
      cy: this.originY,
      from: this.center,
      dist: this.distance,
      q: this.q,
      to: goal,
      progress: 0,
      detail: detail && !reset,
      rotDuration: null,
    };
    this.cancelInput();
    this.velocity = [0, 0];
    this.zoom = 1;
    this.dirty = true;
  }

  private orientation(yaw: number, pitch: number, roll: number): Quat {
    return unit(product(product(axis(1, yaw), axis(0, pitch)), axis(2, roll))) as Quat;
  }

  private detailPoint(view: CameraView): number[] | null {
    if (view.pas || view.selected < 0) return null;
    const point = view.world[view.selected];
    return point && point.length === 3 && Math.hypot(point[0]!, point[1]!, point[2]!) > 1e-4 ? point : null;
  }

  private detailGoal(point: readonly number[]): Quat {
    const radius = Math.hypot(point[0]!, point[1]!, point[2]!);
    const yaw = Math.atan2(point[0]!, point[2]!);
    const pitch = -(Math.asin(clamp(point[1]! / radius, -1, 1)) + DETAIL_ELEVATION);
    const jitter = this.cardId ? jitterFor(this.cardId) : ZERO_JITTER;
    const base = orientation(yaw + jitter.yaw, pitch + jitter.pitch, jitter.roll);
    return unit(product(base, this.detailTurn)) as Quat;
  }

  private align(q: Quat, reference: readonly number[]): Quat {
    return dot(q, reference) < 0 ? mul(q, -1) as Quat : q;
  }

  cancelInput(): void {
    this.zoomGoal = null;
    this.zoomSpeed = 0;
    this.turnGoal = [0, 0];
    this.turnSpeed = [0, 0];
  }

  turn(x: number, y: number): void {
    const delta = product(axis(1, -x), axis(0, -y));
    if (this.detailIndex >= 0) this.detailTurn = unit(product(this.detailTurn, delta)) as Quat;
    this.q = unit(product(this.q, delta)) as Quat;
    this.protectRoutes = 31;
    this.dirty = true;
  }

  magnify(k: number, direct = this.reduced): void {
    const goal = clamp((direct ? this.zoom : (this.zoomGoal ?? this.zoom)) * k, 0.29, this.zoomLimit);
    if (direct) {
      this.cancelInput();
      this.zoom = goal;
    } else {
      if (this.zoomGoal === null && !this.turnGoal.some(Boolean)) this.inputAt = performance.now();
      this.zoomGoal = goal;
    }
    this.protectRoutes = 31;
    this.dirty = true;
  }

  applyInertia(dt: number): boolean {
    const speed = Math.hypot(...this.velocity);
    if (speed <= 0.005) return false;
    this.turn(...mul(this.velocity, (1 - Math.exp(-7 * dt)) / 7) as [number, number]);
    this.velocity = mul(this.velocity, Math.exp(-7 * dt)) as [number, number];
    return true;
  }

  update(now: number, view: CameraView): CameraSnapshot {
    this.reduced = view.reduced;
    this.stepInput(now);
    const size = Math.min(view.width, view.height);
    const goalX = (view.leftEdge + view.rightEdge) / 2;
    this.originY = view.height / 2;
    if (this.centerOffsetX == null || view.reduced) {
      this.centerOffsetX = goalX;
      this.pan = null;
    } else if (!this.flight && this.centerOffsetX !== goalX) {
      if (this.pan?.to !== goalX) this.pan = { from: this.centerOffsetX, to: goalX, start: now };
      const k = clamp((now - this.pan.start) / 280, 0, 1);
      this.centerOffsetX = this.pan.from + (goalX - this.pan.from) * ease(k);
      if (k === 1) this.pan = null;
    }
    this.warpSpeed = 0;
    let focal = Math.max(size * 0.99, Math.max(view.width, view.height) * 0.63);
    this.baseFocal = focal;
    const room = Math.min(view.height, view.rightEdge - view.leftEdge);
    const scale = view.pas
      ? room * 2.09
      : view.selected >= 0
        ? room * 2.18
        : overviewScale(view);
    const target = view.world[view.selected] ?? ZERO;
    const goal = (focal * (view.selected < 0 ? SPAN : 1)) / (scale * this.zoom);
    const point = this.detailPoint(view);
    if (point) {
      if (this.detailIndex !== view.selected) {
        if (this.detailIndex < 0) this.detailReturnQ ??= this.q;
        this.detailIndex = view.selected;
        this.detailTurn = IDENTITY_Q;
      }
    } else if (this.detailIndex >= 0) {
      this.detailIndex = -1;
      this.detailTurn = IDENTITY_Q;
    }
    const detailQ = point ? this.detailGoal(point) : null;
    if (this.flight) {
      const u = view.reduced ? 1 : clamp((now - this.flight.start) / 520, 0, 1);
      const k = u ** 3 * (10 + u * (6 * u - 15));
      this.warpSpeed = 16 * u * u * (1 - u) ** 2;
      focal /= 1 + 0.04 * this.warpSpeed;
      this.centerOffsetX = this.flight.cx * (1 - k) + goalX * k;
      this.originY = this.flight.cy * (1 - k) + this.originY * k;
      this.flight.progress = k;
      this.travel = add(add(target, mul(this.flight.from, -1)), mul(rotate(this.q, [0, 0, 1]), goal - this.flight.dist));
      this.center = mix(this.flight.from, target, k);
      this.distance = this.flight.dist * (1 - k) + goal * k;
      let rotationDone = true;
      if (this.flight.detail && detailQ) {
        const detailTo = this.align(detailQ, this.flight.q);
        if (this.flight.rotDuration === null) {
          const theta = 2 * Math.acos(clamp(Math.abs(dot(this.flight.q, detailTo)), 0, 1)) * 180 / Math.PI;
          this.flight.rotDuration = Math.max(520, theta * 3.75);
        }
        const uRot = view.reduced ? 1 : clamp((now - this.flight.start) / this.flight.rotDuration, 0, 1);
        const kr = uRot ** 3 * (10 + uRot * (6 * uRot - 15));
        this.q = unit(slerp(this.flight.q, detailTo, kr)) as Quat;
        rotationDone = uRot === 1;
      } else if (this.flight.to) this.q = unit(mix(this.flight.q, this.flight.to, k)) as Quat;
      if (u === 1 && rotationDone) this.flight = null;
    } else {
      this.center = target;
      this.distance = goal;
      this.travel = ZERO;
      if (view.reduced) this.centerOffsetX = goalX;
      if (detailQ) this.q = this.align(detailQ, this.q);
    }
    this.basis = IDENTITY_BASIS.map((v) => rotate(this.q, v));
    this.eye = [...this.center.map((v, i) => v + this.basis[2]![i]! * this.distance)];
    this.distance = Math.max(this.distance, 0.001);
    this.focal = focal;
    this.dirty = false;
    return {
      basis: this.basis,
      eye: this.eye,
      focal,
      baseFocal: this.baseFocal,
      originY: this.originY,
      centerOffsetX: this.centerOffsetX ?? goalX,
      distance: this.distance,
      q: this.q,
      center: this.center,
      travel: this.travel,
      warpSpeed: this.warpSpeed,
      flight: this.flight ? { progress: this.flight.progress, from: this.flight.from } : null,
    };
  }

  busy(): boolean {
    return this.dirty || this.flight !== null || this.pan !== null || this.zoomGoal !== null || this.turnGoal.some(Boolean);
  }

  private damp(distance: number, speed: number, dt: number): [number, number] {
    const omega = 27;
    const c = speed + omega * distance;
    const decay = Math.exp(-omega * dt);
    const delta = (distance + c * dt) * decay;
    const v = (speed - omega * c * dt) * decay;
    return this.reduced || (Math.abs(delta) < 0.00025 && Math.abs(v) < 0.008) ? [0, 0] : [delta, v];
  }

  private stepInput(now: number): void {
    if (this.zoomGoal === null && !this.turnGoal.some(Boolean)) return;
    const dt = clamp((now - this.inputAt) * 0.001, 0, 0.05);
    this.inputAt = now;
    this.dirty = true;
    this.protectRoutes = 31;
    if (this.zoomGoal !== null) {
      const [offset, v] = this.damp(Math.log(this.zoom / this.zoomGoal), this.zoomSpeed, dt);
      this.zoom = this.zoomGoal * Math.exp(offset);
      this.zoomSpeed = v;
      if (!offset && !v) this.zoomGoal = null;
    }
    if (this.turnGoal.some(Boolean)) {
      this.turn(
        ...(this.turnGoal.map((angle, i) => {
          const [remaining, v] = this.damp(-angle, this.turnSpeed[i]!, dt);
          this.turnGoal[i] = -remaining;
          this.turnSpeed[i] = v;
          return angle + remaining;
        }) as [number, number]),
      );
    }
  }

  nudgeTurn(x: number, y: number): void {
    if (this.zoomGoal === null && !this.turnGoal.some(Boolean)) this.inputAt = performance.now();
    this.turnGoal = [this.turnGoal[0]! + x, this.turnGoal[1]! + y];
    this.dirty = true;
  }
}
