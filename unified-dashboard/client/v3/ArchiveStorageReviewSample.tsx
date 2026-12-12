import { useMemo, useState } from "react";
import { Button } from "@seosoyoung/soul-ui";
import { ArchiveStorageSection } from "../components/ArchiveStorageSection";
import { ArchiveRunReviewSample } from "./ArchiveRunReviewSample";

type Scene = "none" | "local_fs" | "s3" | "success" | "failure";
export function ArchiveStorageReviewSample() {
  const [scene, setScene] = useState<Scene>("none");
  const request = useMemo(() => (async (_url: RequestInfo | URL, init?: RequestInit) => {
    const kind = scene === "none" ? "none" : scene === "s3" ? "s3" : "local_fs";
    const profile = kind === "s3" ? { id: "sample", kind, endpoint: "https://storage.example.invalid", region: "auto", bucket: "sample-bucket", forcePathStyle: true, accessKeyId: "sample-key", secretAccessKeyConfigured: true }
      : { id: "sample", kind: "local_fs", rootPath: "/example/archive" };
    if (init?.method === "POST") return Response.json({ ok: scene !== "failure", sameDeviceAsDatabase: true, steps: ["put", "head", "get", "delete"].map((step, index) => ({ step, ok: scene !== "failure" || index < 2, error: scene === "failure" && index === 2 ? { code: "hash_mismatch" } : null })) });
    return Response.json({ value: { activeBackendId: kind === "none" ? null : "sample", backends: kind === "none" ? [] : [profile] }, version: 1 });
  }) as typeof fetch, [scene]);
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2" aria-label="견본 상태">
      {(["none", "local_fs", "s3", "success", "failure"] as const).map(item => <Button key={item} type="button" variant="outline" onClick={() => setScene(item)}>{({ none: "사용하지 않음", local_fs: "로컬", s3: "S3", success: "시험 통과", failure: "시험 실패" })[item]}</Button>)}
    </div>
    <div className="config-dialog usage-stats-review-sample"><div className="config-detail" style={{ padding: 0 }}>
      <div className="space-y-4" data-testid="file-storage-tab">
        <ArchiveStorageSection key={scene} request={request} initialResult={scene === "success" || scene === "failure" ? {
          ok: scene === "success", sameDeviceAsDatabase: true,
          steps: (["put", "head", "get", "delete"] as const).map((step, index) => ({ step, ok: scene === "success" || index < 2, error: scene === "failure" && index === 2 ? { code: "hash_mismatch" } : null })),
        } : null} />
        <ArchiveRunReviewSample frame={false} />
      </div>
    </div></div>
  </div>;
}
