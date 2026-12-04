import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type RefObject } from "react";

export function useCardEvidenceDrag(scroll:RefObject<HTMLDivElement|null>,expanded:boolean,count:number,failures:number) {
 const row=useRef<HTMLDivElement|null>(null);
 const pointer=useRef<{id:number;startX:number;scrollLeft:number;dragging:boolean}|null>(null);
 const suppressClick=useRef(false);
 const [overflow,setOverflow]=useState(false);
 const [dragging,setDragging]=useState(false);
 useLayoutEffect(()=>{
  const viewport=scroll.current,content=row.current;
  if(!viewport||!content)return;
  const update=()=>setOverflow(viewport.scrollWidth>viewport.clientWidth);
  update();
  if(typeof ResizeObserver==="undefined")return;
  const observer=new ResizeObserver(update);
  observer.observe(viewport);observer.observe(content);
  return()=>observer.disconnect();
 },[scroll,expanded,count,failures]);
 const onPointerDown=(event:PointerEvent<HTMLDivElement>)=>{
  suppressClick.current=false;
  if(event.pointerType!=="mouse"||event.button!==0||!overflow||!scroll.current)return;
  pointer.current={id:event.pointerId,startX:event.clientX,scrollLeft:scroll.current.scrollLeft,dragging:false};
 };
 const onPointerMove=(event:PointerEvent<HTMLDivElement>)=>{
  const active=pointer.current;
  if(!active||active.id!==event.pointerId||!scroll.current)return;
  const delta=event.clientX-active.startX;
  if(!active.dragging&&Math.abs(delta)>6){
   active.dragging=true;
   event.currentTarget.setPointerCapture(event.pointerId);
   setDragging(true);
  }
  if(active.dragging){
   event.preventDefault();
   window.getSelection()?.removeAllRanges();
   scroll.current.scrollLeft=active.scrollLeft-delta;
  }
 };
 const onPointerUp=(event:PointerEvent<HTMLDivElement>)=>{
  const active=pointer.current;
  if(!active||active.id!==event.pointerId)return;
  suppressClick.current=active.dragging;
  pointer.current=null;
  setDragging(false);
 };
 const onPointerCancel=()=>{pointer.current=null;suppressClick.current=false;setDragging(false);};
 const onClickCapture=(event:MouseEvent<HTMLDivElement>)=>{
  if(!suppressClick.current||event.detail===0)return;
  suppressClick.current=false;
  event.preventDefault();event.stopPropagation();
 };
 return {row,overflow,dragging,onPointerDown,onPointerMove,onPointerUp,onPointerCancel,onClickCapture};
}
