import Fastify from "fastify";
import { registerSseReplayRoutes } from "../src/sse/sse_replay_routes.js";
import { InMemorySseReplayBroadcaster, type SessionStreamEvent } from "../src/sse/replay_broadcaster.js";
import { expect, it, vi } from "vitest";
import { WebSseNotificationChannel } from "../src/notifications/web_sse_notification_channel.js";

it("delivers live to every matching tab and forgets disconnected sinks", async () => {
  const web = new WebSseNotificationChannel();
  const first = vi.fn(), second = vi.fn(), other = vi.fn();
  const message = { title: "Question", body: "Answer?", data: { kind: "card_question", cardId: "c", questionId: "q" } };
  const close = web.subscribe(" Person@example.test ", first);
  const closeSecond = web.subscribe("person@example.test", second);
  web.subscribe("other@example.test", other);
  expect(await web.send("person@example.test", message)).toBe(true);
  close();
  await web.send("person@example.test", message);
  closeSecond();
  expect(await web.send("person@example.test", message)).toBe(false);
  expect(first).toHaveBeenCalledOnce();
  expect(second).toHaveBeenCalledTimes(2);
  expect(other).not.toHaveBeenCalled();
});

it("binds the live stream to its authenticated recipient without allocating a replay id", async () => {
  const app = Fastify();
  const web = new WebSseNotificationChannel();
  const broadcaster = new InMemorySseReplayBroadcaster<SessionStreamEvent>();
  registerSseReplayRoutes(app, {
    session: { broadcaster, loadSnapshot: async () => ({ sessions: [] }) },
    resolveViewer: async () => ({ email: "a@example.test" }),
    webNotifications: web,
  });
  const url = await app.listen({ host: "127.0.0.1", port: 0 });
  const abort = new AbortController();
  const message = { title: "Review", body: "Ready", data: { cardId: "c" } };
  try {
    const response = await fetch(url + "/api/sessions/stream?email=b@example.test", { signal: abort.signal });
    const stream = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    expect((await stream.read()).value).toContain("event: stream_meta");
    expect(await web.send("b@example.test", message)).toBe(false);
    expect(await web.send("a@example.test", message)).toBe(true);
    const frame = (await stream.read()).value!;
    expect(frame).toMatch(/^event: notification\ndata: /);
    expect(JSON.parse(frame.split("data: ")[1]!)).toMatchObject(message);
    expect(broadcaster.replaySince(0, null).latestId).toBe(0);
    abort.abort();
    await vi.waitFor(async () => expect(await web.send("a@example.test", message)).toBe(false));
  } finally {
    abort.abort();
    await app.close();
  }
});
