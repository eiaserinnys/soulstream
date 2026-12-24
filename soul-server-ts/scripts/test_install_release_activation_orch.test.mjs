import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";

import { tsImport } from "tsx/esm/api";
import WebSocket from "ws";

import { startReleaseActivationOrchStub } from "./test_install_release_activation_orch.mjs";

test("test-install orch stub returns one idempotent receipt for repeated registration", async (t) => {
  const stub = await startReleaseActivationOrchStub({
    host: "127.0.0.1",
    port: 0,
    now: () => new Date("2026-08-21T08:00:00.000Z"),
  });
  t.after(async () => await stub.close());

  const socket = new WebSocket(`ws://127.0.0.1:${stub.port}/ws/node`);
  t.after(() => socket.close());
  await once(socket, "open");

  const registration = {
    type: "node_register",
    node_id: "worker-ts",
    release_manifest: { manifest_id: "manifest-1" },
    release_activation: {
      manifest_id: "manifest-1",
      registration_idempotency_key: "registration-key",
    },
  };
  socket.send(JSON.stringify(registration));
  const [firstRaw] = await once(socket, "message");
  socket.send(JSON.stringify(registration));
  const [secondRaw] = await once(socket, "message");

  const first = JSON.parse(firstRaw.toString());
  const second = JSON.parse(secondRaw.toString());
  assert.deepEqual(first, second);
  assert.deepEqual(first, {
    type: "node_register_ack",
    node_id: "worker-ts",
    release_activation_receipt: {
      manifest_id: "manifest-1",
      activation_generation: 1,
      activated_at: "2026-08-21T08:00:00.000Z",
      registration_idempotency_key: "registration-key",
    },
  });

  const health = await fetch(`http://127.0.0.1:${stub.port}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: "ok" });

  const nodes = await fetch(`http://127.0.0.1:${stub.port}/api/nodes`, {
    headers: { authorization: "Bearer ci-test-token" },
  });
  assert.equal(nodes.status, 200);
  assert.deepEqual(await nodes.json(), {
    nodes: [{ nodeId: "worker-ts", connected: true, status: "connected" }],
  });
});

test("test-install orch stub rejects a registration whose manifest identities disagree", async (t) => {
  const stub = await startReleaseActivationOrchStub({ host: "127.0.0.1", port: 0 });
  t.after(async () => await stub.close());

  const socket = new WebSocket(`ws://127.0.0.1:${stub.port}/ws/node`);
  await once(socket, "open");
  socket.send(JSON.stringify({
    type: "node_register",
    node_id: "worker-ts",
    release_manifest: { manifest_id: "manifest-a" },
    release_activation: {
      manifest_id: "manifest-b",
      registration_idempotency_key: "registration-key",
    },
  }));

  const [code, reason] = await once(socket, "close");
  assert.equal(code, 1008);
  assert.match(reason.toString(), /manifest identity mismatch/);
});

test("test-install orch stub serves runtime config the worker parses and merges at the installed port", async (t) => {
  const stub = await startReleaseActivationOrchStub({ host: "127.0.0.1", port: 0 });
  t.after(async () => await stub.close());

  const installedEnv = {
    SOULSTREAM_NODE_ID: "worker-ts",
    SOULSTREAM_UPSTREAM_URL: "ws://127.0.0.1:5200/ws/node",
    AUTH_BEARER_TOKEN: "ci-test-token",
    HOST: "127.0.0.1",
    PORT: "3105",
    ENVIRONMENT: "development",
    EVENT_OUTBOX_DIR: "C:/soulstream-test/cache/event-outbox",
  };
  const response = await fetch(
    `http://127.0.0.1:${stub.port}/api/worker-config/runtime?node_id=worker-ts`,
    {
      headers: {
        authorization: "Bearer ci-test-token",
        "x-soulstream-node-id": "worker-ts",
      },
    },
  );
  assert.equal(response.status, 200);

  const { workerRuntimeConfigResponseSchema } = await tsImport(
    "../src/runtime/worker_runtime_config_types.ts",
    import.meta.url,
  );
  const { applyCentralWorkerRuntimeConfig, validateEffectiveWorkerEnv } = await tsImport(
    "../src/runtime/worker_runtime_config_merge.ts",
    import.meta.url,
  );
  const { parseWorkerBootstrapEnv } = await tsImport("../src/config.ts", import.meta.url);
  const parsed = workerRuntimeConfigResponseSchema.parse(await response.json());
  const effective = validateEffectiveWorkerEnv(applyCentralWorkerRuntimeConfig(
    parseWorkerBootstrapEnv(installedEnv),
    parsed.config,
    installedEnv,
  ));
  assert.equal(effective.PORT, 3105);
});
