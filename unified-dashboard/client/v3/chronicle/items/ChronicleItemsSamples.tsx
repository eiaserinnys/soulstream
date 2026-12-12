import { useState } from "react";
import { Button } from "@seosoyoung/soul-ui";
import { ChronicleCheckItems } from "./ChronicleCheckItems";
import { chronicleReviewItems } from "./chronicle-item-review-fixtures";

export function ChronicleItemsSamples() {
  const [items, setItems] = useState(() => [...chronicleReviewItems]);
  const [target, setTarget] = useState<number | null>(null);
  const [notice, setNotice] = useState("샘플 조작은 이 화면 안에서만 바뀝니다.");
  const confirm = async (itemId: number, confirmed: boolean) => {
    setItems(current => current.map(item => item.id === itemId ? confirmed
      ? { ...item, state: "done", confirmed: { at: new Date().toISOString(), rev: item.rev }, display: "confirmed" }
      : { ...item, state: "doing", confirmed: null, display: "changed", reopened: "샘플에서 확인을 풀었습니다." } : item));
  };
  return <div className="v3-card-check-items-samples" data-testid="chronicle-items-samples">
    <p role="status" className="v3-components-label">{notice}</p>
    <div className="v3-card-check-items-sample-layout">
      <div className="v3-card-check-items-sample-main">
        <ChronicleCheckItems items={items} onConfirmChange={confirm}
          onTargetItem={id => { setTarget(id); setNotice(`${id}번 항목이 커멘트 입력 대상으로 선택됐습니다.`); }}/>
        {target !== null ? <div className="v3-card-check-items-sample-target">
          <span>대상: {target}번 {items.find(item => item.id === target)?.title}</span>
          <Button size="sm" variant="ghost" onClick={() => setTarget(null)}>대상 해제</Button>
        </div> : null}
      </div>
    </div>
  </div>;
}
