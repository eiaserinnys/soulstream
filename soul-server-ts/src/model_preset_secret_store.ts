export class ModelPresetSecretStore {
  private values: ReadonlyMap<string, string> = new Map();
  private readonly listeners = new Set<() => void>();

  get(name: string): string | undefined {
    return this.values.get(name);
  }

  replace(next: ReadonlyMap<string, string>): void {
    const unchanged = next.size === this.values.size
      && [...next].every(([name, value]) => this.values.get(name) === value);
    if (unchanged) return;
    this.values = new Map(next);
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
