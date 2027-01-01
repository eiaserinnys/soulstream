import { expect, test, type Locator, type Page } from "./test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { reviewCard, reviewCardItems } from "../client/v3/components-review-fixtures";

const output = path.resolve("../.local/artifacts/20261004-web-card-view-qa");
const phase = process.env.WEB_CARD_QA_PHASE ?? "after";
const preset = { id: "codex-6.1-quebec", label: "Codex - 6.1 Quebec", backend: "codex", available: true,
  reason: "quota_exhausted", reason_label: "7일 사용량 제한", resets_at: null, usage_warning: false };
async function reduceTransparency(page: Page) {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-motion", value: "reduce" },
    { name: "prefers-reduced-transparency", value: "reduce" },
  ] });
}
async function openHistory(page:Page,detail:Locator,sessionId?:string) {
  await detail.locator('[data-chronicle-menu]').click();
  await page.locator('[data-chronicle-sessions]').click();
  const history=page.locator('[data-card-section="sessions"]');
  const row=sessionId?history.locator(`[data-session-id="${sessionId}"] .v3-run-open`):history.locator('[data-session-id] .v3-run-open').first();
  await row.click();
  await expect(history).toHaveCount(0);
  await expect(page.locator("[data-card-status-picker]")).toHaveCount(0);
}
mkdirSync(output, { recursive: true });
for (const width of [1440, 390]) test(`card opens a selected session conversation ${width}`, async ({ page }) => {
  await page.setViewportSize({width,height:1000});
  await page.emulateMedia({reducedMotion:"reduce",colorScheme:"dark"});
  await page.addInitScript(()=>{localStorage.setItem("ls.webglGlass","0");localStorage.setItem("soul-dashboard-theme","dark");});
  const cards=[
    {...reviewCard,id:"assignee-a",folderId:"folder-amber",title:"담당 있는 카드 A",status:"review" as const,assigneeSessionId:"run-alpha-1"},
    {...reviewCard,id:"assignee-b",folderId:"folder-amber",title:"담당 있는 카드 B",status:"review" as const,assigneeSessionId:"run-beta-1"},
    {...reviewCard,id:"assignee-none",folderId:"folder-amber",title:"담당 없는 카드",status:"review" as const,assigneeKind:null,assigneeSessionId:null},
  ];
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:cards,excludeSessionIdsFromInitialStream:["run-alpha-1"],
    timelineEventCount:2,liveEventText:"담당 세션의 대화 본문입니다."});
  await page.route("**/api/cards/*",route=>{
    const id=new URL(route.request().url()).pathname.split("/").at(-1);
    const card=cards.find(item=>item.id===id);
    return card ? route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[{
      sessionId:"run-alpha-child",cardId:card.id,displayName:"대비 확인",nodeId:"node-m",agentId:"agent-q_codex",
      status:"completed",createdAt:"2026-07-14",updatedAt:"2026-07-14",callerSessionId:null,
    }]}}) : route.fallback();
  });
  await page.goto("/");
  const home=page.getByTestId("card-home"), workspace=page.getByTestId("v3-card-workspace");
  const chat=workspace.getByTestId("v3-card-session-chat"), detail=workspace.getByTestId("card-detail");
  const open=async(id:string)=>home.locator(`[data-card-id="${id}"]`).click({timeout:15000});
  const close=async()=>{
    if(width<760 && await chat.isVisible())await chat.getByRole("button",{name:"채팅 닫기",exact:true}).click();
    await detail.getByRole("button",{name:"카드 닫기",exact:true}).click();
    await expect(workspace).toHaveCount(0);
  };
  await open("assignee-a");
  await expect(detail).toBeVisible();
  await expect(chat).toHaveCount(0);
  await openHistory(page,detail,"run-alpha-1");
  await expect(chat.locator(".v3-chat-session-title")).toHaveText("밀도 기준 정리");await expect(chat).toBeVisible();
  await expect(chat.getByText("담당 세션의 대화 본문입니다. run-alpha-1",{exact:true})).toBeVisible();
  if(width<760)await expect(workspace).toHaveAttribute("data-mobile-view","chat");
  await page.screenshot({path:path.join(output,`after-assignee-a-${width}.png`),animations:"disabled"});
  if(width>=760){
    const edge=workspace.getByTestId("v3-card-workspace-divider");
    const original=(await detail.boundingBox())!.width;
    const box=(await edge.boundingBox())!;
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);
    await page.mouse.down();await page.mouse.move(box.x+box.width/2-40,box.y+box.height/2,{steps:4});await page.mouse.up();
    await expect.poll(async()=>(await detail.boundingBox())!.width).toBeCloseTo(original-40,0);
    await edge.dblclick();
    await expect.poll(async()=>(await detail.boundingBox())!.width).toBeCloseTo(original,0);
    await openHistory(page,detail,"run-alpha-child");
    await expect(chat.locator(".v3-chat-session-title")).toHaveText("대비 확인");
    // The existing status menu refreshes card detail; it must not reset manual selection.
    await detail.getByRole("button",{name:"카드 상태 변경",exact:true}).click();
    await expect(page.locator("[data-card-status-picker]")).toBeVisible();await page.keyboard.press("Escape");
    await expect(chat.locator(".v3-chat-session-title")).toHaveText("대비 확인");
    await expect(chat.getByText("담당 세션의 대화 본문입니다. run-alpha-child",{exact:true})).toBeVisible();
    await page.screenshot({path:path.join(output,`after-assignee-manual-${width}.png`),animations:"disabled"});
  }
  await close();await open("assignee-a");
  await openHistory(page,detail,"run-alpha-1");
  await expect(chat.locator(".v3-chat-session-title")).toHaveText("밀도 기준 정리");
  await close();await open("assignee-b");
  await openHistory(page,detail,"run-beta-1");
  await expect(chat.locator(".v3-chat-session-title")).toHaveText("모바일 탭 구현");
  await expect(chat.getByText("담당 세션의 대화 본문입니다. run-beta-1",{exact:true})).toBeVisible();
  await page.screenshot({path:path.join(output,`after-assignee-b-${width}.png`),animations:"disabled"});
  await close();await open("assignee-none");
  await expect(chat).toHaveCount(0);
  await page.screenshot({path:path.join(output,`after-assignee-none-${width}.png`),animations:"disabled"});
  writeFileSync(path.join(output,`after-assignee-${width}.json`),JSON.stringify({width,
    selected:"run-alpha-1",manualAfterRefresh:width>=760?"run-alpha-child":"verified by desktop and unit tests; existing narrow tabs close the card",sameCardReselected:"run-alpha-1",
    nextCard:"run-beta-1",unassigned:"세션 선택 전 대화 칸 없음",mobileEntry:width<760?"existing chat tab":"existing right column"},null,2));
});
test("detail-chat edge follows the pointer one to one",async({page})=>{
  const captures=path.resolve("../.local/card2208");
  mkdirSync(captures,{recursive:true});
  await page.setViewportSize({width:1920,height:1000});
  await page.emulateMedia({reducedMotion:"reduce",colorScheme:"dark"});
  await page.addInitScript(()=>{localStorage.setItem("ls.webglGlass","0");localStorage.setItem("soul-dashboard-theme","dark");});
  const card={...reviewCard,id:"drag-card",folderId:"folder-amber",title:"폭 조절 검수",status:"review" as const,assigneeSessionId:"run-alpha-1"};
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:[card],timelineEventCount:2,liveEventText:"담당 세션의 대화 본문입니다."});
  await page.route("**/api/cards/drag-card",route=>route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[]}}));
  await page.goto("/");
  await page.getByTestId("card-home").locator('[data-card-id="drag-card"]').click({timeout:15000});
  const workspace=page.getByTestId("v3-card-workspace");
  await workspace.locator("[data-card-chat-toggle]").click();
  await expect(workspace.locator('.v3-card-workspace-pair[data-card-chat="column"][data-card-list]')).toBeVisible();
  await expect(workspace.getByText("담당 세션의 대화 본문입니다. run-alpha-1",{exact:true})).toBeVisible();
  const edge=workspace.getByTestId("v3-card-workspace-divider");
  const edgeX=async()=>(await edge.boundingBox())!.x;
  const waitEdgeMoved=async(from:number,moved:number)=>{
    let current=await edgeX();
    const deadline=Date.now()+5000;
    while(Math.abs(from-current-moved)>2 && Date.now()<deadline){
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
      current=await edgeX();
    }
    return current;
  };
  const box=(await edge.boundingBox())!, x=box.x+box.width/2, y=box.y+box.height/2;
  await page.screenshot({path:path.join(captures,"detail-chat-edge-before.png"),animations:"disabled"});
  const start=await edgeX();
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-120,y,{steps:12});await page.mouse.up();
  const dragged=await waitEdgeMoved(start,120);
  await page.screenshot({path:path.join(captures,"detail-chat-edge-after.png"),animations:"disabled"});
  expect(Math.abs(start-dragged-120),`page.mouse moved the edge ${start-dragged}px of 120px`).toBeLessThanOrEqual(2);
  await edge.dblclick();
  const reset=await waitEdgeMoved(start,0);
  expect(Math.abs(reset-start),`double click reset the edge ${reset-start}px from start`).toBeLessThanOrEqual(2);
  await edge.evaluate(element=>element.addEventListener("pointerdown",event=>{element.dataset.pointer=String((event as PointerEvent).pointerId);},{once:true}));
  const resetBox=(await edge.boundingBox())!, x2=resetBox.x+resetBox.width/2, y2=resetBox.y+resetBox.height/2;
  await page.mouse.move(x2,y2);await page.mouse.down();
  await expect(edge).toHaveAttribute("data-dragging","true");
  await expect(edge).toHaveAttribute("data-pointer",/^-?\d+$/);
  await edge.evaluate((element,from)=>{
    for(let step=1;step<=6;step+=1)element.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:Number(element.dataset.pointer),clientX:from-step*20}));
  },x2);
  const burst=await waitEdgeMoved(reset,120);
  await page.mouse.up();
  expect(Math.abs(reset-burst-120),`moves without a render between them moved the edge ${reset-burst}px of 120px`).toBeLessThanOrEqual(2);
});
test("card review sample opens the selected conversation",async({page})=>{
  test.setTimeout(120_000);
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await reduceTransparency(page);
  await page.addInitScript(()=>localStorage.setItem("ls.webglGlass","0"));
  await installV3VisualQaRoutes(page,{unifiedFolderView:true});
  await page.goto("/dialogues?sample=card-detail");
  expect(await page.evaluate(() => [matchMedia("(prefers-reduced-transparency: reduce)").matches, matchMedia("(prefers-reduced-motion: reduce)").matches])).toEqual([true, true]);
  const workspace=page.getByTestId("v3-card-workspace");
  await expect(workspace).toBeVisible();
  await openHistory(page,workspace.getByTestId("card-detail"));
  await expect(workspace.getByTestId("v3-card-session-chat").locator(".v3-chat-session-title")).toHaveText("세션 행 기본");
  await expect(workspace.getByTestId("card-detail")).toBeVisible();
  await workspace.screenshot({path:path.join(output,"after-assignee-review.png"),animations:"disabled"});
});
test("dialogue card detail stays open after session selection",async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.addInitScript(()=>localStorage.setItem("ls.webglGlass","0"));
  await installV3VisualQaRoutes(page,{unifiedFolderView:true});
  await page.goto("/dialogues?sample=card-detail");
  const workspace=page.getByTestId("v3-card-workspace");
  await openHistory(page,workspace.getByTestId("card-detail"));
  await expect(workspace.getByTestId("v3-card-session-chat").locator(".v3-chat-session-title")).toHaveText("세션 행 기본");
  await expect(workspace.getByTestId("card-detail")).toBeVisible();
  await expect(page.getByRole("button",{name:"다시 열기",exact:true})).toHaveCount(0);
  await workspace.screenshot({path:path.join(output,"after-assignee-dialogue-review.png"),animations:"disabled"});
});
for (const width of [1440, 390]) test(`home cockpit and PAS dock ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.addInitScript(() => {
    localStorage.setItem("soul-dashboard-theme", "dark"); localStorage.setItem("ls.webglGlass", "0");
  });
  await installV3VisualQaRoutes(page, { unifiedFolderView: true });
  await page.goto("/");
  const home = page.getByTestId("card-home");
  await expect(home).toBeVisible();
  await expect(home.getByTestId("cockpit-status-bar")).toBeVisible();
  await expect(home.getByTestId("home-pas-dock")).toBeVisible();
  if (width < 760) {
    await expect(home.getByTestId("home-segment-cockpit")).toHaveAttribute("aria-pressed", "true");
    await home.getByTestId("home-segment-pas").click();
    await expect(home).toHaveAttribute("data-mseg", "pas");
  } else {
    await expect(home.getByTestId("home-splitter")).toHaveAttribute("role", "separator");
    await home.getByTestId("home-splitter").focus();
    await page.keyboard.press("Home");
    await expect(home.getByTestId("home-splitter")).toHaveAttribute("aria-valuenow", "30");
    await page.keyboard.press("End");
    await expect(home.getByTestId("home-splitter")).toHaveAttribute("aria-valuenow", "78");
    await home.getByTestId("home-splitter").dblclick();
    await expect(home.getByTestId("home-splitter")).toHaveAttribute("aria-valuenow", "60");
    await expect.poll(() => page.evaluate(() => localStorage.getItem("soulstream:home-cockpit-split:v1"))).toBe("60");
  }
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({path:path.join(output,`${phase}-home-${width}.png`),animations:"disabled"});
});
test("default comment composer opens from the decision bar",async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.addInitScript(()=>{localStorage.setItem("ls.webglGlass","0");localStorage.setItem("soul-dashboard-theme","dark");});
  const card={...reviewCard,id:"composer-card",folderId:"folder-amber",title:"입력창 검수",status:"review" as const};
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:[card]});
  await page.route("**/api/cards/composer-card",route=>route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[]}}));
  await page.goto("/");
  await page.getByTestId("card-home").locator('[data-card-id="composer-card"]').click({timeout:15000});
  const detail=page.getByTestId("v3-card-workspace").getByTestId("card-detail");
  await detail.getByRole("button",{name:"지시 적기",exact:true}).click();
  await detail.getByPlaceholder("커멘트",{exact:true}).fill("기본 커멘트 입력창 비교");
  await page.evaluate(()=>document.fonts.ready);
  const composer=detail.getByTestId("card-composer");
  const metrics=await composer.evaluate(el=>{
    const surface=el.querySelector('[data-slot="chat-input-composer"]')!,body=el.querySelector('[data-slot="chat-input-body"]')!,send=el.querySelector('[data-testid="send-button"]')!;
    const box=(node:Element)=>{const r=node.getBoundingClientRect(),s=getComputedStyle(node);return {x:r.x,y:r.y,width:r.width,height:r.height,padding:s.padding,font:s.font,radius:s.borderRadius};};
    return {root:box(el),surface:box(surface),body:box(body),send:box(send)};
  });
  await detail.screenshot({path:path.join(output,`${phase}-default-comment.png`),animations:"disabled"});
  writeFileSync(path.join(output,`${phase}-default-comment.json`),JSON.stringify(metrics,null,2));
  await expect(composer).toBeVisible();
});

test("review window uses the actual draft action and home cockpit sample",async({page})=>{
  test.setTimeout(120_000);
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await reduceTransparency(page);
  await page.addInitScript(()=>localStorage.setItem("ls.webglGlass","0"));
  await installV3VisualQaRoutes(page,{unifiedFolderView:true});
  await page.goto("/components");
  expect(await page.evaluate(() => [matchMedia("(prefers-reduced-transparency: reduce)").matches, matchMedia("(prefers-reduced-motion: reduce)").matches])).toEqual([true, true]);
  const sample=page.getByTestId("folder-card-section").first();
  await sample.getByRole("button",{name:"새 카드",exact:true}).click({timeout:45000});
  await expect(page.getByRole("dialog",{name:"새 카드",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"취소",exact:true}).click();
  await sample.getByRole("switch",{name:"완료 포함",exact:true}).click();
  await expect(sample.locator(".v3-folder-done-row").first()).toBeVisible();
  await sample.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,`${phase}-review-cards.png`),animations:"disabled"});
  await expect(page.getByTestId("home-pas-dock")).toBeVisible();
  await page.screenshot({path:path.join(output,`${phase}-review-home.png`),animations:"disabled"});
});

test("card move shows access loss before saving", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  const card = { ...reviewCard, id: "move-card", folderId: "folder-amber",
    title: "접근 권한 이동 확인", status: "review" as const, assigneeSessionId: null, modelPreset: null };
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: [card] });
  await page.route("**/api/cards/move-card", route =>
    route.fulfill({ json: { card, reports: [], questions: [], comments: [], sessions: [] } }));
  let previewFails = true;
  await page.route("**/api/access/move-preview", async route => {
    await new Promise(resolve => setTimeout(resolve, 200));
    if (previewFails) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { people: [{ userId: "one", name: "Jamie", level: "use" },
      { userId: "two", name: "alexandria.with.a.long.account.name@example.test", level: "view" }] } });
  });
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/cards/move-card/execution-settings", route => {
    const body = route.request().postDataJSON();
    writes.push(body);
    return route.fulfill({ json: { card: { ...card, folderId: body.folderId, version: card.version + 1 } } });
  });

  await page.goto("/");
  await page.getByTestId("card-home").locator('[data-card-id="move-card"]').click({ timeout: 15000 });
  const edit = page.getByRole("button", { name: "카드 실행 설정 편집", exact: true });
  const dialog = page.getByRole("dialog", { name: "카드 실행 설정", exact: true });
  const choose = async () => {
    await edit.click();
    await dialog.getByRole("button", { name: "폴더 선택", exact: true }).click();
    await page.getByRole("tab", { name: "전체", exact: true }).click();
    await page.getByRole("button", { name: "Soulstream 운영", exact: true }).click();
  };
  await choose();
  await dialog.getByRole("button", { name: "카드 설정 저장", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "카드 설정 저장", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("alert").getByText("카드를 저장하지 못했습니다.", { exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();

  previewFails = false;
  await choose();
  await dialog.getByRole("button", { name: "카드 설정 저장", exact: true }).click();
  await expect(dialog.getByText("Jamie (use)")).toBeVisible();
  expect(writes).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("warning-desktop.png") });
  const cancel = dialog.getByRole("button", { name: "취소", exact: true });
  const moveAnyway = dialog.getByRole("button", { name: "그래도 이동", exact: true });
  await cancel.focus();
  await page.keyboard.press("Tab");
  await expect(moveAnyway).toBeFocused();
  await cancel.click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(0);
  await choose();
  await dialog.getByRole("button", { name: "카드 설정 저장", exact: true }).click();
  await expect(moveAnyway).toBeVisible();
  await page.setViewportSize({ width: 360, height: 900 });
  await expect(dialog.getByText("alexandria.with.a.long.account.name@example.test (view)")).toBeVisible();
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBeTruthy();
  await page.screenshot({ path: testInfo.outputPath("warning-narrow.png") });
  await dialog.getByRole("button", { name: "그래도 이동", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([expect.objectContaining({ folderId: "folder-ops", confirmAccessLoss: true })]);
  writeFileSync(testInfo.outputPath("operations.md"),
    "# Move warning\n\nVerified pending save, failed preview, Escape and focus return, warning before any write, Tab order, cancellation without a write, narrow resize with a long account name, and explicit confirmation.\n");
});

test("sidebar folder drop warns before reparenting", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await installV3VisualQaRoutes(page, { unifiedFolderView: true });
  const previews: unknown[] = [];
  await page.route("**/api/access/move-preview", route => {
    previews.push(route.request().postDataJSON());
    return route.fulfill({ json: { people: [{ userId: "teammate", name: "Jamie", level: "view" }] } });
  });
  const reorders: unknown[] = [];
  await page.route("**/api/folders/reorder", route => {
    reorders.push(route.request().postDataJSON());
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "가상 프로젝트 펼치기", exact: true }).click();
  const handle = page.getByTestId("v3-project-row-rb-alpha").getByRole("button", { name: "카드 밀도와 계층 최종 QA 이동", exact: true });
  const target = page.getByTestId("v3-project-root-drop");
  const drop = async () => {
    await handle.hover();
    const from = (await handle.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2);
    await expect(target).toHaveClass(/is-visible/);
    const to = (await target.boundingBox())!;
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
    await expect(target).toHaveClass(/is-drop-target/);
    await page.mouse.up();
  };

  const dialog = page.getByRole("alertdialog");
  await drop();
  await expect(dialog.getByText("Jamie (view)")).toBeVisible();
  expect(previews).toEqual([{ kind: "folder", ids: ["rb-alpha"], folderId: null }]);
  expect(reorders).toHaveLength(0);
  await page.screenshot({ path: testInfo.outputPath("sidebar-move-warning.png"), animations: "disabled" });
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(reorders).toHaveLength(0);
  await drop();
  await dialog.getByRole("button", { name: "그래도 이동", exact: true }).click();
  await expect.poll(() => reorders).toEqual([expect.arrayContaining([
    expect.objectContaining({ id: "rb-alpha", parentFolderId: null, confirmAccessLoss: true }),
  ])]);
});

test("카드 상세에서 무한 반복이 쉬고 입력으로 깨어난다", async ({ page }) => {
  await page.clock.install();
  await page.setViewportSize({width:1440,height:1000});
  await page.addInitScript(()=>{localStorage.setItem("ls.webglGlass","0");localStorage.setItem("soul-dashboard-theme","dark");});
  const card={...reviewCard,items:reviewCardItems,id:"rest-card",folderId:"folder-amber",title:"유휴 검수",status:"review" as const};
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:[card]});
  await page.route("**/api/cards/rest-card",route=>route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[]}}));
  await page.goto("/");
  await page.getByTestId("card-home").locator('[data-card-id="rest-card"]').click({timeout:15000});
  const detail=page.getByTestId("v3-card-workspace").getByTestId("card-detail");
  await expect(detail).toBeVisible();
  const running = () => page.evaluate(() => document.getAnimations().filter(
    a => a.playState === "running" && a.effect?.getTiming().iterations === Infinity,
  ).length);
  await expect.poll(running).toBeGreaterThan(0);
  await page.clock.fastForward(61000);
  await expect.poll(running).toBe(0);
  await page.mouse.move(50, 50);
  await expect.poll(running).toBeGreaterThan(0);
});
