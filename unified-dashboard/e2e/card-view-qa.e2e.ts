import { expect, test, type Locator, type Page } from "./test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { installV3VisualQaRoutes } from "./v3-visual-fixtures";
import { reviewCard } from "../client/v3/components-review-fixtures";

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
    {...reviewCard,id:"assignee-a",folderId:"folder-amber",title:"담당 있는 카드 A",assigneeSessionId:"run-alpha-1"},
    {...reviewCard,id:"assignee-b",folderId:"folder-amber",title:"담당 있는 카드 B",assigneeSessionId:"run-beta-1"},
    {...reviewCard,id:"assignee-none",folderId:"folder-amber",title:"담당 없는 카드",assigneeKind:null,assigneeSessionId:null},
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
  const open=async(id:string)=>home.locator(`[data-card-id="${id}"]`).getByRole("button",{name:/카드 .* 열기/}).click({timeout:15000});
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
  const card={...reviewCard,id:"drag-card",folderId:"folder-amber",title:"폭 조절 검수",assigneeSessionId:"run-alpha-1"};
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:[card],timelineEventCount:2,liveEventText:"담당 세션의 대화 본문입니다."});
  await page.route("**/api/cards/drag-card",route=>route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[]}}));
  await page.goto("/");
  await page.getByTestId("card-home").locator('[data-card-id="drag-card"]').getByRole("button",{name:/카드 .* 열기/}).click({timeout:15000});
  const workspace=page.getByTestId("v3-card-workspace");
  await workspace.locator("[data-card-chat-toggle]").click();
  await expect(workspace.locator('.v3-card-workspace-pair[data-card-chat="column"][data-card-list]')).toBeVisible();
  await expect(workspace.getByText("담당 세션의 대화 본문입니다. run-alpha-1",{exact:true})).toBeVisible();
  const edge=workspace.getByTestId("v3-card-workspace-divider");
  const edgeX=async()=>{
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    return (await edge.boundingBox())!.x;
  };
  const box=(await edge.boundingBox())!, x=box.x+box.width/2, y=box.y+box.height/2;
  await page.screenshot({path:path.join(captures,"detail-chat-edge-before.png"),animations:"disabled"});
  const start=await edgeX();
  await page.mouse.move(x,y);await page.mouse.down();await page.mouse.move(x-120,y,{steps:12});await page.mouse.up();
  const dragged=await edgeX();
  await page.screenshot({path:path.join(captures,"detail-chat-edge-after.png"),animations:"disabled"});
  expect(Math.abs(start-dragged-120),`page.mouse moved the edge ${start-dragged}px of 120px`).toBeLessThanOrEqual(2);
  await edge.dblclick();
  const reset=await edgeX();
  await edge.evaluate(element=>element.addEventListener("pointerdown",event=>{element.dataset.pointer=String((event as PointerEvent).pointerId);},{once:true}));
  await page.mouse.move(x,y);await page.mouse.down();
  await edge.evaluate((element,from)=>{
    for(let step=1;step<=6;step+=1)element.dispatchEvent(new PointerEvent("pointermove",{bubbles:true,pointerId:Number(element.dataset.pointer),clientX:from-step*20}));
  },x);
  const burst=await edgeX();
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
  await page.goto("/components");
  expect(await page.evaluate(() => [matchMedia("(prefers-reduced-transparency: reduce)").matches, matchMedia("(prefers-reduced-motion: reduce)").matches])).toEqual([true, true]);
  await page.getByTestId("card-board-sample").locator('[data-card-id="board-size-comparison"] .v3-postit-open').first().click({timeout:45000});
  const workspace=page.getByTestId("v3-card-workspace");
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
for (const width of [1440, 390, 320]) test(`handoff chips stay on one line ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.addInitScript(() => {
    localStorage.setItem("soul-dashboard-theme", "dark"); localStorage.setItem("ls.webglGlass", "0");
    localStorage.setItem("cards-p1-handoff", JSON.stringify({folderId:"folder-amber",nodeId:"node-m",agentId:"agent-q_codex",modelPreset:"codex-6.1-quebec"}));
  });
  await installV3VisualQaRoutes(page, { unifiedFolderView: true });
  let longNames = false;
  await page.route("**/api/folders?sessions=false", route => route.fulfill({json:{folders:[{
    id:"folder-amber",name:longNames ? "아주 긴 폴더 이름을 사용하는 작업 공간 ".repeat(3) : "가상 프로젝트",
    parentFolderId:null,positionKey:"a",archived:false,projectPageId:"project-amber",
  }],sessions:{}}}));
  await page.route("**/api/nodes/*/agents", route => route.fulfill({json:{agents:[{id:"agent-q_codex",
    name:longNames ? "아주 긴 실행 에이전트 이름 ".repeat(3) : "라온빈",backend:"codex",default_preset:preset.id}]}}));
  await page.route("**/api/nodes/*/model-presets", route => route.fulfill({json:{model_presets:[preset]}}));
  const records = [];
  for (const names of ["short", "long"]) {
    longNames = names === "long";
    await page.goto("/");
    const handoff = page.getByTestId("card-home").locator(".v3-today-handoff");
    const input = handoff.getByRole("textbox", {name:"세션 첫 메시지"});
    await expect(input).toBeVisible();
    await expect(handoff.locator(".v3-card-handoff-folder")).toContainText(longNames ? "아주 긴 폴더" : "가상 프로젝트");
    await expect(handoff.locator(".v3-card-handoff-execution")).toContainText(longNames ? "아주 긴 실행" : "라온빈");
    await page.evaluate(() => document.fonts.ready);
    const chips = await handoff.locator(".v3-card-handoff-controls").evaluate(el => {
      const row = el.getBoundingClientRect();
      return { row:{x:row.x,right:row.right,y:row.y,height:row.height}, items:[...el.children].map(node => {
        const r=node.getBoundingClientRect(), label=node.firstElementChild!, arrow=node.lastElementChild!;
        return {x:r.x,right:r.right,y:r.y,height:r.height,labelWidth:label.getBoundingClientRect().width,
          labelScrollWidth:label.scrollWidth,arrowWidth:arrow.getBoundingClientRect().width};
      })};
    });
    const geometry = await inputGeometry(handoff);
    records.push({names,chips,geometry});
    await page.screenshot({path:path.join(output,`${phase}-chips-${names}-${width}.png`),animations:"disabled"});
    writeFileSync(path.join(output,`${phase}-chips-${width}.json`),JSON.stringify(records,null,2));
    expect(chips.items).toHaveLength(2);
    expect(chips.items[0].y).toBe(chips.items[1].y);
    for (const chip of chips.items) {
      expect(chip.height).toBe(chips.row.height);
      expect(chip.right).toBeLessThanOrEqual(chips.row.right + 1);
      expect(chip.labelWidth).toBeGreaterThan(0); expect(chip.arrowWidth).toBeGreaterThan(0);
    }
    expect(geometry.innerGap).toBe(4); expect(geometry.outerGap).toBe(12);
    await handoff.locator(".v3-card-handoff-folder").click();
    await expect(page.locator(".v3-card-folder-picker")).toBeVisible();
    await page.keyboard.press("Escape");
    await handoff.getByRole("button", {name:"실행 조합 선택",exact:true}).click();
    await expect(page.locator(".v3-card-execution-picker")).toBeVisible();
    await page.keyboard.press("Escape");
    await input.fill("입력 본문의 여러 줄은 허용합니다.\n긴 작성문을 유지합니다.");
    await expect(input).toHaveValue(/긴 작성문을 유지합니다/);
    await expect(handoff.getByRole("button",{name:"세션 시작",exact:true})).toBeEnabled();
  }
});
async function inputGeometry(scope: Locator) {
  return scope.evaluate(el => {
    const rect = (selector: string) => {
      const node = el.querySelector(selector)!, r = node.getBoundingClientRect(), s = getComputedStyle(node);
      return { x: r.x, right: r.right, y: r.y, bottom: r.bottom, width: r.width, height: r.height,
        padding: s.padding, font: s.font, radius: s.borderRadius };
    };
    const frame = el.getBoundingClientRect();
    const controls = rect(".v3-card-handoff-controls"), body = rect('[data-slot="chat-input-body"]');
    const surface = rect('[data-slot="chat-input-composer"]');
    return { outerGap: controls.y - frame.y - parseFloat(getComputedStyle(el).borderTopWidth), innerGap: surface.y - controls.bottom, controls, body, surface,
      send: rect('[data-testid="send-button"]'), chip: rect(".v3-card-handoff-chip") };
  });
}
for (const width of [1440, 390]) test(`operational board and handoff ${width}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.addInitScript(() => {
    localStorage.setItem("soul-dashboard-theme", "dark"); localStorage.setItem("ls.webglGlass", "0");
    localStorage.setItem("cards-p1-handoff", JSON.stringify({folderId:"folder-amber",nodeId:"node-m",agentId:"agent-q_codex",modelPreset:""}));
  });
  const cards = Array.from({length: width === 1440 ? 2 : 0}, (_, index) => ({...reviewCard,
    id: `draft-${index}`, folderId: "folder-amber", status: "todo" as const, title: `드래프트 ${index + 1}` }));
  const payloads: Record<string, unknown>[] = [];
  await installV3VisualQaRoutes(page, { unifiedFolderView: true, postitCards: cards,
    onSessionCreate: payload => payloads.push(payload) });
  await page.route("**/api/nodes/*/agents", route => route.fulfill({json:{agents:[{id:"agent-q_codex",
    name:"아주 긴 실행 에이전트 이름을 선택한 상태입니다 ".repeat(3),backend:"codex",default_preset:preset.id}]}}));
  await page.route("**/api/nodes/*/model-presets", route => route.fulfill({json:{model_presets:[preset]}}));
  await page.goto("/");
  const home = page.getByTestId("card-home"), handoff = home.locator(".v3-today-handoff");
  const input = handoff.getByRole("textbox", {name:"세션 첫 메시지"});
  await expect(input).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const empty = await inputGeometry(handoff);
  await page.screenshot({path:path.join(output,`${phase}-main-${width}.png`),animations:"disabled"});
  writeFileSync(path.join(output,`${phase}-empty-${width}.json`),JSON.stringify(empty,null,2));
  // RED baseline demonstrates that this assertion detects the reported additive spacing defect.
  expect(empty.innerGap).toBeLessThan(empty.outerGap);
  const board = home.locator(".v3-card-board"), draft = board.locator('[data-board-column="todo"]');
  const head = draft.locator(".v3-detail-section-head"), add = home.getByRole("button",{name:"새 카드",exact:true});
  if (cards.length) await expect(head).toContainText(`드래프트${cards.length}개`);
  else await expect(draft).toHaveCount(0);
  await expect(add).toHaveAttribute("data-slot","dashboard-icon-cap");
  await expect(add).toHaveClass(/dashboard-icon-cap--small/);
  const boardGeometry = await board.evaluate(el => ({
    heads:[...el.querySelectorAll('.v3-card-board-column > .v3-detail-section-head')].map(node=>node.getBoundingClientRect().y),
    lanes:[...el.querySelectorAll('.v3-card-board-lane')].map(node=>node.getBoundingClientRect().y),
    draft:[...el.querySelectorAll('[data-board-column="todo"] .v3-detail-section-head > *')].map(node=>{
      const r=node.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};}),
  }));
  if (boardGeometry.lanes.length) expect(Math.max(...boardGeometry.lanes)-Math.min(...boardGeometry.lanes)).toBeLessThanOrEqual(1);
  if (boardGeometry.heads.length) expect(Math.max(...boardGeometry.heads)-Math.min(...boardGeometry.heads)).toBeLessThanOrEqual(1);
  const centers=boardGeometry.draft.map(r=>r.y+r.height/2);
  if (centers.length) expect(Math.max(...centers)-Math.min(...centers)).toBeLessThanOrEqual(1);
  await add.click(); await expect(page.getByRole("dialog",{name:"새 카드",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"취소",exact:true}).click();
  const text = "작성 중인 긴 문장을 보존합니다.\n".repeat(30);
  await input.fill(text); await input.focus();
  await handoff.getByRole("button",{name:"실행 조합 선택",exact:true}).click();
  const picker=page.locator(".v3-card-execution-picker");
  const option=picker.getByRole("button",{name:`${preset.label} ${preset.reason_label}`,exact:true});
  await expect(option).toBeEnabled(); await option.click();
  await picker.getByRole("button",{name:"확인",exact:true}).click();
  await expect(input).toHaveValue(text);
  await expect(handoff.getByText(preset.label,{exact:true})).toHaveClass("text-destructive");
  const long = await inputGeometry(handoff);
  expect(long.send.height).toBe(empty.send.height); expect(long.chip.height).toBe(empty.chip.height);
  expect(long.send.right).toBeLessThanOrEqual(width); expect(long.innerGap).toBeLessThan(long.outerGap);
  await page.screenshot({path:path.join(output,`${phase}-long-${width}.png`),animations:"disabled"});
  await page.setViewportSize({width:width===390?844:1210,height:width===390?390:834});
  await expect(input).toHaveValue(text);
  await page.setViewportSize({width,height:1000});
  await handoff.getByRole("button",{name:"세션 시작",exact:true}).click();
  await expect.poll(()=>payloads.length).toBe(1); expect(payloads[0]).toMatchObject({model_preset:preset.id});
  if(width<760){await page.getByTestId("v3-mobile-tab-projects").click();await page.getByTestId("v3-mobile-project-list").getByRole("button",{name:"가상 프로젝트",exact:true}).click();}
  else await page.getByTestId("v3-all-projects").getByRole("button",{name:"가상 프로젝트",exact:true}).click();
  const folder=page.getByTestId("folder-card-section");
  await expect(folder.locator('[data-board-column="done"]')).toHaveCount(0);
  await folder.getByRole("button",{name:"새 카드",exact:true}).click();
  const dialog=page.getByRole("dialog",{name:"새 카드",exact:true});
  await expect(dialog.getByRole("button",{name:"폴더 선택",exact:true})).toHaveText("가상 프로젝트");
  await dialog.getByRole("button",{name:"취소",exact:true}).click();
  await folder.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,`${phase}-folder-${width}.png`),animations:"disabled"});
  writeFileSync(path.join(output,`${phase}-metrics-${width}.json`),JSON.stringify({empty,long,boardGeometry,payloads},null,2));
});

test("default comment composer opens from the decision bar",async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.addInitScript(()=>{localStorage.setItem("ls.webglGlass","0");localStorage.setItem("soul-dashboard-theme","dark");});
  const card={...reviewCard,id:"composer-card",folderId:"folder-amber",title:"입력창 검수"};
  await installV3VisualQaRoutes(page,{unifiedFolderView:true,postitCards:[card]});
  await page.route("**/api/cards/composer-card",route=>route.fulfill({json:{card,reports:[],questions:[],comments:[],sessions:[]}}));
  await page.goto("/");
  await page.getByTestId("card-home").getByRole("button",{name:"카드 입력창 검수 열기",exact:true}).click({timeout:15000});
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

test("review window uses the actual draft action and handoff",async({page})=>{
  await page.setViewportSize({width:1440,height:1000});
  await page.emulateMedia({reducedMotion:"reduce"});
  await reduceTransparency(page);
  await page.addInitScript(()=>localStorage.setItem("ls.webglGlass","0"));
  await installV3VisualQaRoutes(page,{unifiedFolderView:true});
  await page.goto("/components");
  expect(await page.evaluate(() => [matchMedia("(prefers-reduced-transparency: reduce)").matches, matchMedia("(prefers-reduced-motion: reduce)").matches])).toEqual([true, true]);
  const sample=page.getByTestId("card-board-sample");
  await sample.getByRole("button",{name:"새 카드",exact:true}).click({timeout:30000});
  await expect(page.getByRole("dialog",{name:"새 카드",exact:true})).toBeVisible();
  await page.getByRole("button",{name:"취소",exact:true}).click();
  await sample.getByRole("button",{name:"전부 완료",exact:true}).click();
  await expect(sample.locator('[data-board-column="todo"]')).toHaveCount(0);
  await sample.scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(output,`${phase}-review-board.png`),animations:"disabled"});
  await page.locator("#components-input").scrollIntoViewIfNeeded();
  await expect(page.locator(".v3-card-handoff")).toBeVisible();
  await page.screenshot({path:path.join(output,`${phase}-review-input.png`),animations:"disabled"});
});
