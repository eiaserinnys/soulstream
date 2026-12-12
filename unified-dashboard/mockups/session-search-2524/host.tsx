import { useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Button } from "@seosoyoung/soul-ui";
import { states, type DemoState } from "../../client/v3/search-mockup/fixtures";
import "../_shell/mockup.css";
import "../../client/v3/v3-card-board.css";
import "../_shell/host.css";
import "./studio.css";

const widths = [1440, 768, 390];

function ToggleGroup<T extends string | number>({ label, items, value, change }: {
  label: string; items: [T, string][]; value: T; change(value: T): void;
}) {
  return <div className="v3-completed-periods" role="group" aria-label={label}>
    {items.map(([id, text]) => <Button key={id} size="sm" variant="ghost" aria-pressed={value === id} onClick={() => change(id)}>{text}</Button>)}
  </div>;
}

function Studio() {
  const [params] = useState(() => new URLSearchParams(location.search));
  const [theme, setTheme] = useState(params.get("theme") === "dark" ? "dark" : "light");
  const [variant, setVariant] = useState(params.get("variant") === "b" ? "b" : "a");
  const [phase, setPhase] = useState(params.get("phase") === "2" ? "2" : "1");
  const [width, setWidth] = useState(widths.includes(Number(params.get("w"))) ? Number(params.get("w")) : 1440);
  const [state, setState] = useState(params.get("state") ?? "ready");
  const [src] = useState("./frame.html?" + params.toString());
  const stage = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  function send(message: object) {
    frame.current?.contentWindow?.postMessage(message, location.origin);
  }
  function remember(key: string, value: string) {
    const next = new URLSearchParams(location.search);
    next.set(key, value);
    history.replaceState(null, "", "?" + next.toString());
  }
  function show(demo: DemoState, query?: string) {
    setState(demo);
    remember("state", demo);
    send({ type: "search:studio", state: demo, query });
  }
  useLayoutEffect(() => {
    const available = stage.current!;
    const canvas = frame.current!;
    const layout = () => {
      const scale = Math.min(1, available.clientWidth / width);
      canvas.style.width = width + "px";
      canvas.style.height = available.clientHeight / scale + "px";
      canvas.style.transform = `scale(${scale})`;
    };
    const observer = new ResizeObserver(layout);
    observer.observe(available);
    layout();
    return () => observer.disconnect();
  }, [width]);
  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    send({ type: "mockup:theme", theme });
  }, [theme]);

  return <div className="v3-shell mockup-host text-foreground">
    <header className="v3-detail-section-head mockup-host-header search-studio">
      <a className="search-studio-title" href="./index.html">세션 검색 시안</a>
      <ToggleGroup label="시안" items={[["a", "A 검색대"], ["b", "B 결과 서랍"]]} value={variant} change={next => {
        setVariant(next); remember("variant", next); send({ type: "search:studio", variant: next });
      }} />
      <ToggleGroup label="화면 폭" items={widths.map(value => [value, String(value)])} value={width} change={next => {
        setWidth(next); remember("w", String(next));
      }} />
      <ToggleGroup label="단계" items={[["1", "Phase 1"], ["2", "Phase 2"]]} value={phase} change={next => {
        setPhase(next); remember("phase", next); send({ type: "search:studio", phase: next });
      }} />
      <ToggleGroup label="테마" items={[["light", "라이트"], ["dark", "다크"]]} value={theme} change={next => {
        setTheme(next); remember("theme", next);
      }} />
      <div className="search-studio-demos" role="group" aria-label="빠른 시연">
        <Button size="sm" variant="outline" onClick={() => show("ready")}>후보 비교</Button>
        <Button size="sm" variant="outline" onClick={() => show("tool")}>도구로 이동</Button>
        <Button size="sm" variant="outline" onClick={() => show("old")}>이전 원문</Button>
      </div>
      <select id="demo-state" aria-label="시연 상태" value={state} onChange={event => show(event.target.value as DemoState)}>
        {Object.entries(states).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <nav aria-label="관련 자료"><a href="https://pages.eiaserinnys.me/d/session-search-ux-2524-app/">앱 시안</a>
        <a href="https://pages.eiaserinnys.me/d/session-search-ux-2524-report/">합의 리포트</a></nav>
    </header>
    <div className="mockup-host-stage" ref={stage}>
      <iframe className="mockup-host-frame" ref={frame} title="세션 검색 웹 시안" src={src}
        onLoad={() => send({ type: "mockup:theme", theme })} />
    </div>
  </div>;
}

createRoot(document.getElementById("root")!).render(<Studio />);
