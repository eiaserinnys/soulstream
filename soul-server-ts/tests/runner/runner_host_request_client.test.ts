import { describe, expect, it, vi } from "vitest";

import { runnerControlResponseFrame } from "../../src/runner/frame_protocol.js";
import { RunnerIpcFrameTooLargeError } from "../../src/runner/runner_ipc_connection.js";
import {
  RunnerHostRequestClient,
  RunnerHostUnavailableError,
} from "../../src/runner/runner_host_request_client.js";

describe("RunnerHostRequestClient", () => {
  it("retries with one correlation id and returns a recovered host response before its deadline", async () => {
    const send = vi.fn(async () => {});
    const request = vi.fn()
      .mockRejectedValueOnce(new Error("connection closed"))
      .mockImplementationOnce(async (frame) => runnerControlResponseFrame(
        frame.correlationId,
        { status: "ok", data: ["entry"] },
      ));
    const client = new RunnerHostRequestClient(
      () => ({ request, send } as never),
      async () => {},
    );

    await expect(client.call("detached_event", "publish", [{}], {
      timeoutMs: 50,
      deadlineMs: 50,
      retryDelayMs: 0,
    })).resolves.toEqual(["entry"]);
    expect(request).toHaveBeenCalledTimes(2);
    expect(request.mock.calls[0]?.[0].correlationId).toBe(
      request.mock.calls[1]?.[0].correlationId,
    );
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      kind: "host_call_applied",
      correlationId: request.mock.calls[1]?.[0].correlationId,
    }));
  });

  it("keeps post-accept host calls alive across overall and per-attempt timeout boundaries", async () => {
    vi.useFakeTimers();
    try {
      let attempt = 0;
      const send = vi.fn(async () => {});
      const request = vi.fn(async (
        frame,
        options: { timeoutMs: number },
      ) => {
        attempt += 1;
        if (attempt <= 2) {
          await new Promise((_, reject) => {
            setTimeout(
              () => reject(new Error(`attempt ${attempt} timed out`)),
              options.timeoutMs,
            );
          });
        }
        return runnerControlResponseFrame(
          frame.correlationId,
          { status: "ok", data: ["late-entry"] },
        );
      });
      const client = new RunnerHostRequestClient(
        () => ({ request, send } as never),
      );

      const result = client.call("detached_event", "publish", [{}], {
        timeoutMs: 10,
        retryDelayMs: 5,
      });
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(5);
      await vi.advanceTimersByTimeAsync(10);
      await vi.advanceTimersByTimeAsync(5);

      await expect(result).resolves.toEqual(["late-entry"]);
      expect(request).toHaveBeenCalledTimes(3);
      expect(request.mock.calls.map(([frame]) => frame.correlationId)).toEqual([
        request.mock.calls[0]?.[0].correlationId,
        request.mock.calls[0]?.[0].correlationId,
        request.mock.calls[0]?.[0].correlationId,
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ends otherwise-unbounded missing-host retries at an explicit deadline", async () => {
    const delay = vi.fn(async (_ms: number, signal?: AbortSignal) =>
      await new Promise<void>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }));
    const client = new RunnerHostRequestClient(() => undefined, delay);

    const request = client.call("detached_event", "publish", [{}], {
      timeoutMs: 50,
      deadlineMs: 10,
      retryDelayMs: 1,
    });
    await expect(request).rejects.toThrow("timed out after 10ms");
    await expect(request).rejects.toBeInstanceOf(RunnerHostUnavailableError);
    expect(delay).toHaveBeenCalledOnce();
  }, 200);

  it("bounds server-absent retries instead of blocking forever", async () => {
    const delay = vi.fn(async () => {});
    const client = new RunnerHostRequestClient(() => undefined, delay);

    const request = client.call("detached_event", "publish", [{}], {
      timeoutMs: 10,
      attempts: 3,
      retryDelayMs: 1,
    });
    await expect(request).rejects.toThrow("failed after 3 attempts");
    await expect(request).rejects.toBeInstanceOf(RunnerHostUnavailableError);
    expect(delay).toHaveBeenCalledTimes(2);
  });

  it("aborts retry immediately and leaves no hidden pending loop", async () => {
    const controller = new AbortController();
    const delay = vi.fn(async () => controller.abort(new Error("runner stopping")));
    const client = new RunnerHostRequestClient(() => undefined, delay);

    await expect(client.call("detached_event", "publish", [{}], {
      signal: controller.signal,
      timeoutMs: 10,
      attempts: 3,
    })).rejects.toThrow("runner stopping");
    expect(delay).toHaveBeenCalledOnce();
  });

  it("fails an oversized non-observational frame without retrying", async () => {
    const error = new RunnerIpcFrameTooLargeError();
    const request = vi.fn(async () => {
      throw error;
    });
    const delay = vi.fn(async () => {});
    const client = new RunnerHostRequestClient(
      () => ({ request, send: vi.fn() } as never),
      delay,
    );

    await expect(client.call("detached_event", "publish", [{}], {
      timeoutMs: 10,
      deadlineMs: 10_000,
      retryDelayMs: 1,
    })).rejects.toBe(error);
    expect(request).toHaveBeenCalledOnce();
    expect(delay).not.toHaveBeenCalled();
  });

  it("preserves the last error as the cause when the overall deadline expires", async () => {
    const failure = new Error("host request failed");
    const request = vi.fn(async () => {
      throw failure;
    });
    const client = new RunnerHostRequestClient(
      () => ({ request, send: vi.fn() } as never),
      async () => await new Promise((resolve) => setTimeout(resolve, 5)),
    );

    let thrown: unknown;
    try {
      await client.call("detached_event", "publish", [{}], {
        timeoutMs: 1_000,
        deadlineMs: 25,
        retryDelayMs: 5,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(RunnerHostUnavailableError);
    expect(thrown).toMatchObject({
      message: "Runner host request detached_event.publish timed out after 25ms",
      cause: failure,
    });
  });

  it("applies one deadline across retries when a connected host stops responding", async () => {
    const request = vi.fn(async (_frame, options: { signal: AbortSignal }) =>
      await new Promise((_, reject) => {
        options.signal.addEventListener("abort", () => reject(options.signal.reason), {
          once: true,
        });
      }));
    const client = new RunnerHostRequestClient(() => ({ request } as never));

    const requestResult = client.call("detached_event", "publish", [{}], {
      timeoutMs: 10,
      attempts: 61,
      retryDelayMs: 1,
    });
    await expect(requestResult).rejects.toThrow("timed out after 10ms");
    await expect(requestResult).rejects.toBeInstanceOf(RunnerHostUnavailableError);
    expect(request).toHaveBeenCalledOnce();
  });
});
