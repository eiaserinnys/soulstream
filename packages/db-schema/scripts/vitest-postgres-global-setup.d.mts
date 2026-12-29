export default function setup(context: {
  getProvidedContext(): { includesPostgresTests?: boolean };
  provide(key: "sharedPostgresTestUrl", value: string): void;
  provide(key: "sharedPostgresEphemeral", value: boolean): void;
}): Promise<(() => void) | undefined>;
