/** @vitest-environment happy-dom */
import { act } from "react";
import { type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CardCheckItem, CardItemEvidence } from "@seosoyoung/soul-ui/cards/card-types";
import { CardEvidenceStrip } from "./CardEvidenceStrip";
import { clearAttachmentAssetCache } from "./attachment-asset-loader";
import { createDomView, enableReactAct } from "../tests/dom_test_helpers";

const viewer=vi.hoisted(()=>vi.fn());
vi.mock("./CardImageViewer",()=>({CardImageViewer:(props:unknown)=>{viewer(props);return null;}}));
const attachment=(label:string,mime:string):CardItemEvidence=>({type:"link",url:`/${label}`,label,attachment_id:label,read_context:{type:"card",id:"c"},descriptor:{attachment_id:label,name:label,mime_type:mime,byte_size:512,checksum_sha256:null,width:null,height:null,preview_kind:"info",preview_mime_type:null},originalUrl:`/${label}`,posterUrl:null,durationMs:null});
const video={...attachment("영상","video/mp4"),posterUrl:"/poster.png",durationMs:59400};
const image=(label:string):CardItemEvidence=>({type:"image",url:`/${label}.png`,label,posterUrl:null,durationMs:null});
const item=(id:number,display:CardCheckItem["display"],evidence:CardItemEvidence[]):CardCheckItem=>({id,title:`항목 ${id}`,state:"done",result:null,evidence,caveat:null,rev:1,confirmed:null,fixOpen:0,reopened:null,from:null,createdAt:"2026-01-01",reportedAt:null,display});
const items=[item(1,"confirmed",[image("확인 그림")]),item(2,"reported",[image("미확인 그림"),video,{type:"link",url:"https://example.test",label:"링크",posterUrl:null,durationMs:null},attachment("파일","text/plain")])];
let container:HTMLDivElement,root:Root,mobile=false;
beforeEach(()=>{enableReactAct();vi.stubGlobal("PointerEvent",MouseEvent);Object.defineProperty(window,"matchMedia",{configurable:true,value:()=>({matches:mobile,addEventListener(){},removeEventListener(){}})});({ container, root } = createDomView());viewer.mockClear();});
afterEach(async()=>{await act(()=>root.unmount());container.remove();mobile=false;clearAttachmentAssetCache();vi.restoreAllMocks();});
const render=async()=>act(()=>root.render(<CardEvidenceStrip items={items}/>));
const click=async(text:string)=>act(()=>[...container.querySelectorAll("button")].find(node=>node.textContent?.includes(text))!.click());
it("counts and orders all evidence with unconfirmed media first and chips last",async()=>{
 await render();
 expect(container.textContent).toContain("증거 5건");
 expect(container.querySelector('[aria-label="그림 2"]')).not.toBeNull();
 expect(container.querySelector('[aria-label="영상 1"]')).not.toBeNull();
 expect(container.querySelector('[aria-label="링크 2"]')).not.toBeNull();
 expect([...container.querySelectorAll("img")].map(node=>node.alt)).toEqual(["미확인 그림","영상","확인 그림"]);
 expect(container.querySelector('img[alt="확인 그림"]')!.compareDocumentPosition(container.querySelector('a[title="링크"]')!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});
it("shows video poster, play and duration and opens the video source",async()=>{
 await render();
 const poster=container.querySelector<HTMLImageElement>('img[alt="영상"]')!;
 expect(poster.getAttribute("src")).toBe("/poster.png");
 expect(poster.closest("button")?.textContent).toContain("0:59");
 expect(poster.closest("button")?.querySelector('[data-evidence-play]')).not.toBeNull();
 await act(()=>poster.closest("button")!.click());
 expect(viewer.mock.lastCall?.[0].image.attachment.originalUrl).toBe("/영상");
 expect(viewer.mock.lastCall?.[0].attachments.map((value:{name:string})=>value.name)).toEqual(["미확인 그림","영상","확인 그림"]);
});
it("turns failed images and posters into chips",async()=>{
 await render();
 await act(()=>{container.querySelector('img[alt="영상"]')!.dispatchEvent(new Event("error"));container.querySelector('img[alt="미확인 그림"]')!.dispatchEvent(new Event("error"));});
 expect(container.querySelector('img[alt="영상"]')).toBeNull();
 expect(container.querySelector('img[alt="미확인 그림"]')).toBeNull();
 expect(container.querySelector('a[title="영상"]')).not.toBeNull();
 expect(container.querySelector('a[title="미확인 그림"]')).not.toBeNull();
});
it("opens non-asset evidence with the same URL the strip thumbnail uses",async()=>{
 const preview={...image("미리보기 그림"),url:"/original.png",previewUrl:"/preview.png",originalUrl:"/original.png"};
 await act(()=>root.render(<CardEvidenceStrip items={[item(1,"reported",[preview])]}/>));
 const thumb=container.querySelector<HTMLImageElement>('img[alt="미리보기 그림"]')!;
 expect(thumb.getAttribute("src")).toBe("/preview.png");
 await act(()=>thumb.closest("button")!.click());
 expect(viewer.mock.lastCall?.[0].image.src).toBe("/preview.png");
 expect(viewer.mock.lastCall?.[0].image.attachment).toMatchObject({previewUrl:"/preview.png",originalUrl:"/preview.png",source:{kind:"markdown-image",src:"/preview.png",alt:"미리보기 그림"}});
});
it("starts expanded on desktop and toggles",async()=>{await render();expect(container.textContent).toContain("접기");await click("접기");expect(container.textContent).toContain("펼치기");expect(container.querySelectorAll('[data-evidence-stack] img')).toHaveLength(3);await click("펼치기");expect(container.textContent).toContain("접기");});
it("starts folded on mobile and expands",async()=>{mobile=true;await render();expect(container.textContent).toContain("펼치기");expect(container.querySelectorAll('[data-evidence-stack] img')).toHaveLength(3);await click("펼치기");expect(container.textContent).toContain("접기");});
