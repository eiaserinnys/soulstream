/**
 * 검수 창의 설정 창 「노드 배치와 격리」 탭 견본. 저장은 이 전송 안에서만 일어난다.
 * `nodePlacement`: loading, failure. `defaultNode`: set(기본), none, disconnected.
 * `isolationDocument`: present(기본), absent. `nodePlacementSave`: success(기본), conflict, invalid.
 */
import { useOrchestratorStore } from "../store/orchestrator-store";

const longName = "offline-".repeat(12);
const longPath = `/tmp/sample/${"restricted-directory-".repeat(8)}end`;

const sampleDocument = () => ({
  additionalSensitiveRoots: ["/tmp/sample-secret", longPath],
  writableSensitiveRoots: ["/tmp/sample-secret"],
  readOnlyReexposedPaths: ["/tmp/sample-secret/readable"],
  nodes: { "node-a": { additionalSensitiveRoots: [], writableSensitiveRoots: [], readOnlyReexposedPaths: [] } },
  localMcp: [{ serverId: "server-a", nodeId: "node-a", port: 4300, envExports: [] }],
  excludedMcpServerNames: ["server-a"],
});

const errorResponse = (status: number, code: string, message: string, issues: Array<{ path: string[]; message: string }> = []) =>
  Response.json({ detail: { error: { code, message, issues } } }, { status });

export function createNodePlacementFixture(search: string): typeof fetch {
  const query = new URLSearchParams(search);
  const state = query.get("nodePlacement");
  const save = query.get("nodePlacementSave") ?? "success";
  const defaultNode = query.get("defaultNode") ?? "set";
  const nodeId = defaultNode === "disconnected" ? `node-${longName}z` : "node-a";
  let node = defaultNode === "none"
    ? { value: null as unknown, version: 0, source: "default" }
    : { value: { nodeId } as unknown, version: 3, source: "settings" };
  let isolation = query.get("isolationDocument") === "absent"
    ? { value: null as unknown, version: 0, source: "default" }
    : { value: sampleDocument() as unknown, version: 2, source: "settings" };
  return async (input, init) => {
    const forNode = String(input).endsWith("/default-execution-node");
    if (init?.method !== "PUT") {
      useOrchestratorStore.getState().setNodes(["node-a", "node-b"].map(id => ({
        nodeId: id, host: "sample.invalid", port: 0, status: "connected", capabilities: {}, connectedAt: 0, sessionCount: 0,
      })));
      if (state === "loading") return new Promise<Response>(() => {});
      if (state === "failure") return errorResponse(503, "SETTINGS_UNAVAILABLE", "설정 저장소에 연결하지 못했습니다.");
      return Response.json(forNode ? node : isolation);
    }
    const prefix = forNode ? "DEFAULT_EXECUTION_NODE" : "SESSION_ISOLATION";
    if (save === "conflict") return errorResponse(409, `${prefix}_CONFLICT`, "Settings changed; reload before saving");
    if (save === "invalid") return errorResponse(422, `${prefix}_INVALID`, "Invalid settings", forNode ? [] : [
      { path: ["writableSensitiveRoots"], message: `Writable root is not a sensitive root: ${longPath}` },
      { path: ["localMcp", "0", "port"], message: "Expected number" },
    ]);
    const next = { value: JSON.parse(String(init.body)).value as unknown, version: (forNode ? node : isolation).version + 1, source: "settings" };
    if (forNode) node = next;
    else isolation = next;
    return Response.json(next);
  };
}
