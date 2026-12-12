import { useMemo, useState } from "react";
import { Button } from "@seosoyoung/soul-ui";
import { ArchiveRunSection } from "../components/ArchiveRunSection";
import { createArchiveRunFixture } from "./dialogues-api-archive-run";

type Scene = "off" | "internal" | "external" | "failure" | "verify-warning" | "verify-failure" | "empty" | "loading" | "load-error" | "save-conflict" | "save-failure" | "save-invalid";
const labels: Record<Scene, string> = {
  off: "꺼짐", internal: "내장", external: "외부", failure: "실패 경고", "verify-warning": "검증 경고", "verify-failure": "검증 실패", empty: "빈 목록",
  loading: "불러오는 중", "load-error": "불러오기 오류", "save-conflict": "저장 충돌", "save-failure": "저장 실패", "save-invalid": "잘못된 입력",
};
export function ArchiveRunReviewSample({ frame = true }: { frame?: boolean }) {
  const [scene, setScene] = useState<Scene>("off");
  const request = useMemo(() => {
    const fixture = createArchiveRunFixture(scene);
    return (async (url: RequestInfo | URL, init?: RequestInit) => {
      if (String(url) === "/api/admin/settings/archive-run") {
        if (init?.method === "PUT") {
          if (scene === "save-conflict") { fixture.bumpVersion(); return Response.json({ detail: { error: { code: "archive_run_conflict" } } }, { status: 409 }); }
          if (scene === "save-failure") return Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 });
          if (scene === "save-invalid") return Response.json({ detail: { error: { code: "archive_run_invalid" } } }, { status: 400 });
          return Response.json(fixture.save((JSON.parse(String(init.body)) as { value: Parameters<typeof fixture.save>[0] }).value));
        }
        if (scene === "loading") await new Promise(resolve => setTimeout(resolve, 5000));
        if (scene === "load-error") return Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 });
        return Response.json(fixture.read());
      }
      if (scene === "loading") await new Promise(resolve => setTimeout(resolve, 5000));
      if (scene === "load-error") return Response.json({ detail: { error: { code: "archive_run_unavailable" } } }, { status: 503 });
      return Response.json(fixture.status());
    }) as typeof fetch;
  }, [scene]);
  const section = <ArchiveRunSection key={scene} request={request} />;
  return <div className="space-y-4">
    <div className="flex flex-wrap gap-2" aria-label="실행 견본 상태">
      {(Object.keys(labels) as Scene[]).map(item => <Button key={item} type="button" variant="outline" onClick={() => setScene(item)}>{labels[item]}</Button>)}
    </div>
    {frame ? <div className="config-dialog usage-stats-review-sample"><div className="config-detail" style={{ padding: 0 }}>
      <div data-testid="file-storage-tab">{section}</div>
    </div></div> : section}
  </div>;
}
