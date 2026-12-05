import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { writeFileAtomically } from "@soulstream/atomic-file-rename";
import { z } from "zod";

import type { IsolationPolicy } from "./session_isolation_contract.js";
import { loadBundledIsolationPolicy, parseIsolationPolicy } from "./session_isolation_policy.js";

const REFRESH_INTERVAL_MS = 30_000;

const rootListShape = {
  additionalSensitiveRoots: z.array(z.string()),
  writableSensitiveRoots: z.array(z.string()),
  readOnlyReexposedPaths: z.array(z.string()),
};

const RuntimeResponseSchema = z.object({
  value: z.object({
    ...rootListShape,
    node: z.object(rootListShape),
    localMcp: z.array(z.custom<IsolationPolicy["localMcp"]["optional"][number]>()),
    excludedMcpServerNames: z.array(z.string()),
  }).nullable(),
  version: z.number().int().nonnegative(),
});

type RuntimeResponse = z.infer<typeof RuntimeResponseSchema>;
export type SessionIsolationCentralDocument = NonNullable<RuntimeResponse["value"]>;

/** 번들 일반 규칙에 중앙 문서를 합치고, 합친 결과를 정책 검사로 다시 확인한다. */
export function applyCentralIsolationDocument(
  base: IsolationPolicy,
  document: SessionIsolationCentralDocument,
): IsolationPolicy {
  const merge = (key: keyof typeof rootListShape) =>
    [...new Set([...base.filesystem[key], ...document[key], ...document.node[key]])];
  return parseIsolationPolicy({
    ...base,
    localMcp: {
      ...base.localMcp,
      optional: [...base.localMcp.optional, ...document.localMcp],
      excludedServerNames: document.excludedMcpServerNames,
    },
    filesystem: {
      ...base.filesystem,
      additionalSensitiveRoots: merge("additionalSensitiveRoots"),
      writableSensitiveRoots: merge("writableSensitiveRoots"),
      readOnlyReexposedPaths: merge("readOnlyReexposedPaths"),
    },
  });
}

type Options = {
  cachePath: string;
  runtimeUrl: string;
  headers?: Readonly<Record<string, string>>;
  logger: { warn(bindings: Record<string, unknown>, message: string): void };
  fetchRuntime?: () => Promise<unknown>;
};

/** 중앙 격리 문서의 직전 정상본을 메모리와 디스크에 둔다. */
export class SessionIsolationCentralSource {
  private current: RuntimeResponse | undefined;
  private timer: NodeJS.Timeout | undefined;
  private inFlight: Promise<void> | undefined;

  constructor(private readonly options: Options) {}

  async initialize(): Promise<void> {
    try {
      this.current = this.validate(JSON.parse(await readFile(this.options.cachePath, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        this.options.logger.warn({ err: error }, "Cached session isolation settings are unreadable");
      }
    }
    await this.refresh();
    this.timer = setInterval(() => { void this.refresh(); }, REFRESH_INTERVAL_MS);
    this.timer.unref();
  }

  /** 받은 적이 없거나 중앙에 문서가 없으면 null. 내용이 같으면 같은 객체다. */
  document(): SessionIsolationCentralDocument | null {
    return this.current?.value ?? null;
  }

  refresh(): Promise<void> {
    if (!this.inFlight) this.inFlight = this.fetchAndApply().finally(() => { this.inFlight = undefined; });
    return this.inFlight;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private async fetchAndApply(): Promise<void> {
    try {
      const next = this.validate(
        this.options.fetchRuntime ? await this.options.fetchRuntime() : await this.fetchRuntime(),
      );
      if (isDeepStrictEqual(this.current, next)) return;
      this.current = next;
      await mkdir(dirname(this.options.cachePath), { recursive: true });
      await writeFileAtomically(this.options.cachePath, JSON.stringify(next));
    } catch (error) {
      this.options.logger.warn(
        { err: error },
        "Central session isolation settings unavailable or invalid; keeping the last successful document",
      );
    }
  }

  private async fetchRuntime(): Promise<unknown> {
    const response = await fetch(this.options.runtimeUrl, {
      headers: this.options.headers,
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) throw new Error(`Session isolation runtime returned HTTP ${response.status}`);
    return await response.json();
  }

  private validate(payload: unknown): RuntimeResponse {
    const response = RuntimeResponseSchema.parse(payload);
    if (response.value) applyCentralIsolationDocument(loadBundledIsolationPolicy().policy, response.value);
    return response;
  }
}
