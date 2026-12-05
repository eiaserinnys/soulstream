import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  makeScenario,
  readJsonFile,
  seedNode,
  startLauncher,
  waitForStarted,
  writeDefaults,
} from "./helpers.mjs";

async function makeScenarioWithoutAddress(t, name) {
  const scenario = await makeScenario(name);
  t.after(scenario.close);
  await writeDefaults(scenario.root, scenario.orch.url, {
    upstream: undefined,
    node_ws_url: undefined,
    check_interval_secs: 3600,
  });
  await scenario.publish(scenario.source.firstCommit);
  return scenario;
}

async function startUntilChildRuns(scenario, env) {
  const handle = startLauncher({ portableDir: scenario.source.portableDir, env });
  const earlyExit = handle.exit.then((result) => {
    throw new Error(`launcher가 먼저 끝났습니다 (${result.code}).\n${handle.output}`);
  });
  try {
    await Promise.race([waitForStarted(handle, scenario.stateDir, { timeoutMs: 90000 }), earlyExit]);
    return await readJsonFile(join(scenario.stateDir, "home", "child-env.json"));
  } finally {
    earlyExit.catch(() => {});
    handle.stop();
    await handle.exit;
  }
}

const wsUrlOf = (upstream) => `${upstream.replace(/^http/, "ws")}/ws/node`;

test("이미 참여한 노드는 defaults에 주소가 없어도 묻지 않고 node.json 주소로 기동한다", async (t) => {
  const scenario = await makeScenarioWithoutAddress(t, "address-joined");
  await seedNode(scenario.stateDir, scenario.orch.url);

  const childEnv = await startUntilChildRuns(scenario, scenario.env({ PORTABLE_NODE_ANSWERS: "" }));

  assert.equal(childEnv.SOULSTREAM_UPSTREAM_URL, wsUrlOf(scenario.orch.url));
  assert.equal(scenario.orch.state.pairingCount, 0);
});

test("주소가 없는 새 노드는 PORTABLE_NODE_ANSWERS의 주소를 node.json에 남긴다", async (t) => {
  const scenario = await makeScenarioWithoutAddress(t, "address-answered");
  const answers = JSON.stringify({ node_id: "portable-test-node", upstream: scenario.orch.url });

  const childEnv = await startUntilChildRuns(scenario, scenario.env({ PORTABLE_NODE_ANSWERS: answers }));

  const node = await readJsonFile(join(scenario.stateDir, "node.json"));
  assert.equal(node.upstream, scenario.orch.url);
  assert.equal(node.node_ws_url, wsUrlOf(scenario.orch.url));
  assert.equal(childEnv.SOULSTREAM_UPSTREAM_URL, wsUrlOf(scenario.orch.url));
});

test("주소가 없는 새 노드에 답이 없고 대화형이 아니면 무엇을 넣을지 알리고 멈춘다", async (t) => {
  const scenario = await makeScenarioWithoutAddress(t, "address-missing");

  const handle = startLauncher({
    portableDir: scenario.source.portableDir,
    env: scenario.env({ PORTABLE_NODE_ANSWERS: "" }),
  });
  const result = await handle.exit;

  assert.notEqual(result.code, 0);
  assert.match(handle.output, /PORTABLE_NODE_ANSWERS 환경변수로 node_id, upstream\(중앙 주소\) 값/);
  assert.equal(existsSync(join(scenario.stateDir, "node.json")), false);
  assert.equal(scenario.orch.state.pairingCount, 0);
});
