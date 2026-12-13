export class SeededRandom {
  private seed: number;

  constructor(seed = 82117) {
    this.seed = seed >>> 0;
  }

  next(): number {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }

  noise(): number {
    return this.next() + this.next() + this.next() - 1.5;
  }
}
