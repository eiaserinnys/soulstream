/** @vitest-environment happy-dom */
import {afterEach,expect,it} from "vitest";
import {cardWorkspaceLayout,cardWorkspaceLayoutForKey,resizeCardWorkspace} from "./card-workspace-layout";
import {readV3CardWorkspaceLayout,writeV3CardWorkspaceLayout,V3_CARD_WORKSPACE_STORAGE_KEY} from "./v3-session-panel-width";
afterEach(()=>localStorage.clear());
it("defaults to exactly 750 and 900 in wide windows and rounds the smaller pair",()=>{
 expect(cardWorkspaceLayout(2200)).toMatchObject({totalWidth:1666,cardWidth:750,chatWidth:900});
 expect(cardWorkspaceLayout(1072)).toMatchObject({totalWidth:1072,cardWidth:480,chatWidth:576,minimum:268});
});
it("clamps both handles to the absolute panel minimum and adjusts ratio at the pair minimum",()=>{
 const min=cardWorkspaceLayout(1072,resizeCardWorkspace(1072,{totalWidth:900,ratio:0.7},500,"left")!);
 expect(min).toMatchObject({totalWidth:552,cardWidth:268,chatWidth:268,ratio:0.5});
 expect(cardWorkspaceLayout(1072,resizeCardWorkspace(1072,null,-2000,"middle")!).cardWidth).toBe(268);
 expect(cardWorkspaceLayout(1072,resizeCardWorkspace(1072,null,2000,"middle")!).chatWidth).toBe(268);
 expect(resizeCardWorkspace(2200,null,-1000,"left")!.totalWidth).toBe(2200);
 const smaller=cardWorkspaceLayout(1072,{totalWidth:2000,ratio:0.8});
 expect(smaller.totalWidth).toBe(1072);expect(smaller.chatWidth).toBe(268);
});
it("remembers explicit adjustments across openings and clears them with Home",()=>{
 expect(readV3CardWorkspaceLayout()).toBeNull();
 const chosen=resizeCardWorkspace(2200,null,100,"left")!;writeV3CardWorkspaceLayout(chosen);
 expect(readV3CardWorkspaceLayout()).toEqual({totalWidth:chosen.totalWidth,ratio:chosen.ratio});
 expect(cardWorkspaceLayout(2200,readV3CardWorkspaceLayout()).totalWidth).toBe(1566);
 writeV3CardWorkspaceLayout(cardWorkspaceLayoutForKey(2200,chosen,"Home","middle")!);
 expect(localStorage.getItem(V3_CARD_WORKSPACE_STORAGE_KEY)).toBeNull();
 expect(cardWorkspaceLayout(2200,readV3CardWorkspaceLayout()).cardWidth).toBe(750);
 expect(cardWorkspaceLayoutForKey(2200,null,"Enter","left")).toBeUndefined();
});
it("preserves the middle divider preference while the left edge temporarily clamps both panels",()=>{
 const current={totalWidth:1072,ratio:0.6};
 const narrow=resizeCardWorkspace(1072,current,2000,"left")!;
 expect(narrow.ratio).toBe(0.6);
 expect(cardWorkspaceLayout(1072,narrow)).toMatchObject({cardWidth:268,chatWidth:268,ratio:0.5});
 const restored=resizeCardWorkspace(1072,narrow,-2000,"left")!;
 expect(cardWorkspaceLayout(1072,restored).cardWidth).toBe(cardWorkspaceLayout(1072,current).cardWidth);
});
it("does not remember a left drag that changes no width, and a middle-only edit keeps automatic total width",()=>{
 expect(resizeCardWorkspace(1072,null,-100,"left")).toBeUndefined();
 const middle=resizeCardWorkspace(1072,null,100,"middle")!;
 expect(middle.totalWidth).toBeNull();expect(cardWorkspaceLayout(2192,middle).totalWidth).toBe(1666);
});
it("fits both panels and the gap even when the workspace is smaller than its normal minimum",()=>{
 for(const width of [0,10,16,20,30]){
  const value=cardWorkspaceLayout(width,{totalWidth:2000,ratio:0.9});
  expect(value.ratio).toBeGreaterThanOrEqual(0);expect(value.ratio).toBeLessThanOrEqual(1);
  expect(value.cardWidth).toBeGreaterThanOrEqual(0);expect(value.chatWidth).toBeGreaterThanOrEqual(0);
  expect(value.cardWidth+value.chatWidth+value.gap).toBeLessThanOrEqual(value.totalWidth);
 }
});

it("clamps the card rail width and restores its saved preference", async()=>{
 const {cardRailWidth, CARD_RAIL_DEFAULT_WIDTH, CARD_RAIL_MIN_WIDTH, CARD_RAIL_MAX_WIDTH}=await import("./card-workspace-layout");
 const {readV3CardRailWidth,writeV3CardRailWidth,V3_CARD_RAIL_STORAGE_KEY}=await import("./v3-session-panel-width");
 expect(CARD_RAIL_DEFAULT_WIDTH).toBe(384);
 expect(cardRailWidth(null,1200)).toBe(384);
 expect(cardRailWidth(10,1200)).toBe(CARD_RAIL_MIN_WIDTH);
 expect(cardRailWidth(1000,1200)).toBe(CARD_RAIL_MAX_WIDTH);
 expect(cardRailWidth(600,800)).toBe(336);
 writeV3CardRailWidth(460);
 expect(readV3CardRailWidth()).toBe(460);
 writeV3CardRailWidth(null);
 expect(localStorage.getItem(V3_CARD_RAIL_STORAGE_KEY)).toBeNull();
 expect(cardRailWidth(readV3CardRailWidth(),1200)).toBe(384);
});

it("keeps the listed desk width on its own and fills the screen when the default cannot sit beside the navigation", async()=>{
 const {cardSheetBounds,cardSheetWidth}=await import("./card-workspace-layout");
 const {readV3CardSheetWidth,writeV3CardSheetWidth,V3_CARD_SHEET_STORAGE_KEY}=await import("./v3-session-panel-width");
 expect(cardSheetWidth(null,1440,1144,null)).toBe(913);
 expect(cardSheetWidth(1113,1440,1144,null)).toBe(1113);
 expect(cardSheetBounds(1440,null)).toEqual({minimum:848,maximum:1408});
 expect(cardSheetWidth(2000,1440,1144,null)).toBe(1408);
 expect(cardSheetWidth(100,1440,1144,null)).toBe(848);
 expect(cardSheetWidth(null,1440,1144,600)).toBe(1064);
 expect(cardSheetWidth(null,900,604,null)).toBe(868);
 writeV3CardSheetWidth(1113.4);
 expect(readV3CardSheetWidth()).toBe(1113);
 writeV3CardSheetWidth(null);
 expect(localStorage.getItem(V3_CARD_SHEET_STORAGE_KEY)).toBeNull();
});
