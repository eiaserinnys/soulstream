/** @vitest-environment happy-dom */
import { act } from 'react';import { createRoot } from 'react-dom/client';import { beforeEach,expect,it,vi } from 'vitest';
import { usePersistentSessionStartup } from './use-persistent-session-startup';
import { setPersistentSessionLastSessionId,setPersistentSessionStartScreen } from '../lib/persistent-session-device-preferences';
import { enableReactAct } from "../tests/dom_test_helpers";
const mocks=vi.hoisted(()=>({list:vi.fn(),navigate:vi.fn()}));
vi.mock('@seosoyoung/soul-ui',async importOriginal=>{const actual=await importOriginal<typeof import('@seosoyoung/soul-ui')>();return {...actual,useAuth:()=>({user:{email:'startup@example.com'},isLoading:false,isAuthenticated:true}),useToast:()=>({showToast:vi.fn()})};});
vi.mock('../lib/persistent-sessions',()=>({createPersistentSessionsApi:()=>({list:mocks.list})}));
vi.mock('../dashboard-navigation',()=>({navigateDashboard:(...args:any[])=>mocks.navigate(...args)}));
enableReactAct();
const EMAIL='startup@example.com';
const legacyKey='soulstream-pas-device:startup@example.com';
const setWidth=(width:number)=>Object.defineProperty(window,'innerWidth',{configurable:true,value:width});
const renderAt=async(path:string)=>{const root=createRoot(document.createElement('div'));function H(){usePersistentSessionStartup(window.location.pathname);return null}await act(async()=>root.render(<H/>));return root};
beforeEach(()=>{localStorage.clear();mocks.list.mockReset();mocks.navigate.mockReset();window.history.replaceState(null,'','/');setWidth(1024);});
it('evaluates once, prefers the last valid PAS, and home does not bounce',async()=>{setPersistentSessionStartScreen(EMAIL,'pas');setPersistentSessionLastSessionId(EMAIL,'b');mocks.list.mockResolvedValue({sessions:[{session_id:'a'},{session_id:'b'}]});
 const root=createRoot(document.createElement('div'));function Harness({path}:{path:string}){usePersistentSessionStartup(path);return null}
 await act(async()=>root.render(<Harness path="/"/>));expect(mocks.navigate).toHaveBeenCalledWith('/persistent/b',true);
 await act(async()=>root.render(<Harness path="/persistent/b"/>));await act(async()=>root.render(<Harness path="/"/>));expect(mocks.list).toHaveBeenCalledTimes(1);act(()=>root.unmount());});
it.each(['/components','/persistent/a','/?session=external','/?card=card-1','/?document=doc-1','/?folder=folder-1','/?page=page-1'])('honors explicit entry %s',async path=>{setPersistentSessionStartScreen(EMAIL,'pas');mocks.list.mockClear();mocks.navigate.mockClear();window.history.replaceState(null,'',path);const root=await renderAt(path);expect(mocks.list).not.toHaveBeenCalled();act(()=>root.unmount());});
it.each([
 [[],null,'/persistent'],
 [[{session_id:'a'}],null,'/persistent/a'],
 [[{session_id:'a'},{session_id:'b'}],'deleted','/persistent'],
])('handles startup PAS inventory %j',async(sessions,last,target)=>{mocks.list.mockClear();mocks.navigate.mockClear();setPersistentSessionStartScreen(EMAIL,'pas');setPersistentSessionLastSessionId(EMAIL,last);mocks.list.mockResolvedValue({sessions});const root=await renderAt('/');if(target)expect(mocks.navigate).toHaveBeenCalledWith(target,true);else expect(mocks.navigate).not.toHaveBeenCalled();act(()=>root.unmount());});

it('opens the PAS window by default and stays on the card board when board is chosen',async()=>{
 for(const [stored,expected] of [[undefined,'/persistent/only'],['board',null]] as const){
  localStorage.clear();mocks.list.mockClear();mocks.navigate.mockClear();
  if(stored)setPersistentSessionStartScreen(EMAIL,stored);
  mocks.list.mockResolvedValue({sessions:[{session_id:'only'}]});
  const root=await renderAt('/');
  if(expected){expect(mocks.navigate).toHaveBeenCalledTimes(1);expect(mocks.navigate).toHaveBeenCalledWith(expected,true);}
  else {expect(mocks.navigate).not.toHaveBeenCalled();expect(mocks.list).not.toHaveBeenCalled();}
  act(()=>root.unmount());
 }
});
it('opens the constellation from the root only at 768px and wider',async()=>{
 for(const [width,expected] of [[768,'/constellation'],[1024,'/constellation'],[767,null]] as const){
  localStorage.clear();mocks.list.mockClear();mocks.navigate.mockClear();setWidth(width);setPersistentSessionStartScreen(EMAIL,'constellation');
  const root=await renderAt('/');
  if(expected){expect(mocks.navigate).toHaveBeenCalledTimes(1);expect(mocks.navigate).toHaveBeenCalledWith(expected,true);expect(mocks.list).not.toHaveBeenCalled();}
  else expect(mocks.navigate).not.toHaveBeenCalled();
  act(()=>root.unmount());
 }
 setWidth(1024);
});
it('migrates the legacy openOnStart flag when the start screen is read',async()=>{
 for(const [legacy,expected] of [[false,null],[true,'/persistent/only']] as const){
  localStorage.clear();mocks.list.mockClear();mocks.navigate.mockClear();localStorage.setItem(legacyKey,JSON.stringify({openOnStart:legacy}));mocks.list.mockResolvedValue({sessions:[{session_id:'only'}]});
  const root=await renderAt('/');
  if(expected)expect(mocks.navigate).toHaveBeenCalledWith(expected,true);else {expect(mocks.navigate).not.toHaveBeenCalled();expect(mocks.list).not.toHaveBeenCalled();}
  act(()=>root.unmount());
 }
});
it('does not override explicit deep link intent with the start screen preference',async()=>{
 localStorage.clear();mocks.list.mockClear();mocks.navigate.mockClear();setPersistentSessionStartScreen(EMAIL,'constellation');window.history.replaceState(null,'','/?card=card-1');
 const root=await renderAt('/');expect(mocks.navigate).not.toHaveBeenCalled();expect(mocks.list).not.toHaveBeenCalled();act(()=>root.unmount());
});
it('sends an empty inventory to /persistent once per page load and does not resend after returning home',async()=>{
 localStorage.clear();mocks.list.mockClear();mocks.navigate.mockClear();setPersistentSessionStartScreen(EMAIL,'pas');
 mocks.list.mockResolvedValue({sessions:[]});
 const root=await renderAt('/');
 expect(mocks.navigate).toHaveBeenCalledTimes(1);expect(mocks.navigate).toHaveBeenCalledWith('/persistent',true);
 act(()=>root.unmount());
});
