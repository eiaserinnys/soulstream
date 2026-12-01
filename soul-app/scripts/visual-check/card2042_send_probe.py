from __future__ import annotations

import json
import os
import re
import sys
from pathlib import Path

worktree, bundle, out = (Path(value).resolve() for value in sys.argv[1:4])
sys.path.insert(0, str(worktree / 'soul-app/scripts/visual-check'))
from playwright.sync_api import sync_playwright
from parity_harness import BundleServer, FRAMES, Run

out.mkdir(parents=True, exist_ok=True)
source = next((bundle / '_expo/static/js/web').glob('ComponentReview-*.js')).read_bytes()
match = re.search(rb"const (\w+)=await (\w+)\.getCard\((\w+)\),(\w+)='undefined'==typeof window\?null:new URLSearchParams\(window\.location\?\.search\?\?''\)\.get\('cardSessions'\);if\('public-review-1'===\3", source)
assert match, 'getCard 위치를 찾지 못함'
detail, inner, card_id, params = match.groups()
objects = list(re.finditer(rb"(\w+)=\{\.\.\.(\w+),getCardProgress:async \w+=>", source[max(0, match.start()-2000):match.start()]))
assert objects and objects[-1].group(2) == inner, '검수 API 위치를 찾지 못함'
outer = objects[-1].group(1).decode()
items = [{"id": index, "title": f"검수 항목 {index}", "state": "done",
          "result": "화면 결과를 확인했습니다.", "evidence": [], "caveat": None, "rev": 1,
          "confirmed": {"at": "2026-10-01T00:00:00Z", "rev": 1} if index > 1 else None,
          "fixOpen": 0, "reopened": None, "from": None, "createdAt": "2026-10-01T00:00:00Z",
          "reportedAt": "2026-10-01T00:00:00Z", "display": "confirmed" if index > 1 else "reported"} for index in range(1, 4)]
filler = [{"id": f"history-{index}", "cardId": "public-review-1", "authorKind": "agent", "authorId": "agent",
           "sessionId": None, "kind": "comment", "body": f"이전 경과 글 {index}: 화면에서 결과를 확인했습니다.",
           "createdAt": f"2026-10-01T00:{index:02}:00Z"} for index in range(1, 13)]
question = {"id": "send-question", "cardId": "public-review-1", "sessionId": "public-session", "text": "검수할 질문입니다.",
            "options": None, "answer": None, "askedAt": "2026-11-30T00:00:00Z", "answeredAt": None}
if os.environ.get('PROBE_OLD_QUESTION'):
    question['askedAt'] = '2026-09-01T00:00:00Z'
injected = f"""
if({card_id.decode()}==='public-review-1'){{
 {detail.decode()}.card.nodeId='public-node';
 const confirmations=(window.__card2042Confirmations??={{}});
 const applyConfirmations=card=>({{...card,version:card.version+(window.__card2042ConfirmationCount??0),items:card.items.map(item=>{{
  const confirmed=confirmations[item.id];
  return confirmed===undefined?item:{{...item,confirmed,display:confirmed?'confirmed':'reported'}};
 }})}});
 const fixtureCard={{...{detail.decode()}.card,items:{json.dumps(items, ensure_ascii=False)}}};
 {detail.decode()}.card=applyConfirmations(fixtureCard);
 {detail.decode()}.comments=[...{detail.decode()}.comments,...{json.dumps(filler, ensure_ascii=False)},...(window.__card2042Sent??[]),...(window.__card2042Remote??[])];
 if(['answer','choice'].includes(new URLSearchParams(window.location.search).get('sendMode')))
  {detail.decode()}.questions=[{{...{json.dumps(question, ensure_ascii=False)},...(new URLSearchParams(window.location.search).get('sendMode')==='choice'?{{options:['확인'],askedAt:'2026-10-01T00:06:30Z'}}:{{}}),answer:window.__card2042Answer??null,answeredAt:window.__card2042Answer?new Date().toISOString():null}}];
 {outer}.addCardComment=async(id,input)=>{{const saved={{id:input.idempotencyKey,cardId:id,authorKind:'user',authorId:'public-user',sessionId:null,kind:'comment',...input,createdAt:new Date().toISOString()}};(window.__card2042Sent??=[]).push(saved);return saved}};
 {outer}.answerCardQuestion=async(id,questionId,input)=>{{window.__card2042Answer=input.answer??input.option;return {{card:{detail.decode()}.card,folderId:{detail.decode()}.card.folderId}}}};
 {outer}.confirmCardItem=async(id,itemId,confirmed)=>{{
  const item=fixtureCard.items.find(item=>item.id===itemId);
  confirmations[itemId]=confirmed?{{at:new Date().toISOString(),rev:item.rev}}:null;
  window.__card2042ConfirmationCount=(window.__card2042ConfirmationCount??0)+1;
  const card=applyConfirmations(fixtureCard);
  return {{card,folderId:card.folderId}};
 }};
}}
""".encode()
replacement = (b'const ' + detail + b'=await ' + inner + b'.getCard(' + card_id + b');' + injected
               + b"const " + params + b"='undefined'==typeof window?null:new URLSearchParams(window.location?.search??'').get('cardSessions');if('public-review-1'===" + card_id)
measure = """text => {
 const scroll=document.querySelector('[data-testid="card-detail-scroll"]');
 const dock=document.querySelector('[data-testid="card-detail-dock"]').getBoundingClientRect();
 const p=scroll.getBoundingClientRect();
 const textNode=[...scroll.querySelectorAll('*')].find(el=>el.children.length===0&&el.textContent===text);
 const r=textNode?.getBoundingClientRect();
 return {top:Math.round(scroll.scrollTop),max:scroll.scrollHeight-scroll.clientHeight,
  shortBy:scroll.scrollHeight-scroll.clientHeight-Math.round(scroll.scrollTop),
  text:r?{top:r.top,bottom:r.bottom,viewportTop:p.top,viewportBottom:Math.min(p.bottom,dock.top),
   visible:r.top>=p.top&&r.bottom<=Math.min(p.bottom,dock.top)}:null};
}"""
results = {}
with BundleServer(bundle, {match.group(0): replacement}) as server, sync_playwright() as playwright:
    browser = playwright.chromium.launch(headless=True)
    run = Run(browser, server.base, out, 'resend')
    for mode in (os.environ['PROBE_MODE'],) if os.environ.get('PROBE_MODE') else ('item', 'general', 'choice', 'remote'):
        results[mode] = {}
        for frame in (frame for frame in FRAMES if not os.environ.get('PROBE_FRAME') or frame[0] == os.environ['PROBE_FRAME']):
            frame_id = frame[0]
            page = run.open(frame, query=f'&sendMode={mode}' + ('&progressError=1' if mode == 'remote' else ''))
            try:
                page.get_by_test_id('postit-open-public-review-1').first.click()
                page.get_by_test_id('settings-segment-card-detail-comments').wait_for(state='visible')
                page.wait_for_timeout(1200)
                if mode == 'item':
                    page.get_by_test_id('card-check-item-1-fix').click()
                    page.wait_for_timeout(500)
                scroll = page.get_by_test_id('card-detail-scroll')
                if mode == 'check':
                    checkbox = page.get_by_test_id('card-item-checkbox-1')
                    checkbox.scroll_into_view_if_needed()
                    checkmark = checkbox.get_by_test_id('card-item-checkbox-1-checkmark')
                    before = checkmark.count()
                    checkbox.click()
                    page.wait_for_function('() => Boolean(window.__card2042Confirmations?.[1])')
                    checkmark.wait_for(state='visible')
                    after = checkmark.count()
                    page.screenshot(path=str(out / f'app-check-{frame_id}.png'))
                    results[mode][frame_id] = {'before': before, 'after': after, 'passed': before == 0 and after == 1}
                    (out / 'app-send.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
                    continue
                if mode == 'choice':
                    choice = page.get_by_test_id('card-question-choice-0')
                    choice.scroll_into_view_if_needed()
                    scroll.hover()
                    page.mouse.wheel(0, -50)
                    page.wait_for_timeout(400)
                    before = page.evaluate(measure, '')
                    page.screenshot(path=str(out / f'app-choice-before-{frame_id}.png'))
                    choice.click()
                    page.wait_for_function('() => Boolean(window.__card2042Answer)')
                    page.wait_for_timeout(700)
                    after = page.evaluate(measure, '')
                    page.screenshot(path=str(out / f'app-choice-after-{frame_id}.png'))
                    results[mode][frame_id] = {'before': before, 'after': after,
                                               'passed': abs(after['top'] - before['top']) <= 1}
                    (out / 'app-send.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
                    continue
                if mode == 'remote':
                    scroll.hover()
                    page.mouse.wheel(0, -400)
                    page.wait_for_timeout(400)
                    before = page.evaluate(measure, '')
                    page.evaluate("""() => { window.__card2042Remote = [{id:'remote',cardId:'public-review-1',authorKind:'agent',authorId:'agent',sessionId:null,kind:'comment',body:'다른 세션의 새 글',createdAt:'2026-10-01T01:00:00Z'}]; window.__cardProgressRecovered=true; }""")
                    page.get_by_label('경과 다시 시도', exact=True).click()
                    page.get_by_text('다른 세션의 새 글', exact=True).first.wait_for(state='attached')
                    page.wait_for_timeout(700)
                    after = page.evaluate(measure, '')
                    results[mode][frame_id] = {'before': before, 'after': after,
                                               'passed': abs(after['top'] - before['top']) <= 1}
                    (out / 'app-send.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
                    continue
                scroll.evaluate("""el => { const original=el.scroll.bind(el); window.__probeScrollCalls=[];
                  el.scroll=(options)=>{ window.__probeScrollCalls.push({options,top:el.scrollTop,max:el.scrollHeight-el.clientHeight}); return original(options); }; }""")
                scroll.hover()
                page.mouse.wheel(0, -600)
                page.wait_for_timeout(400)
                text = f'직접 보낸 {mode} 글'
                before = page.evaluate(measure, text)
                assert before['shortBy'] >= 300, (mode, frame_id, before)
                page.evaluate('() => { window.__probeScrollCalls=[]; }')
                page.get_by_test_id('chat-composer-text-input').filter(visible=True).first.fill(text)
                label = '답 보내기' if mode == 'answer' else '커멘트 보내기'
                page.get_by_label(label, exact=True).click()
                page.get_by_text(text, exact=True).first.wait_for(state='attached')
                page.wait_for_function("() => Boolean(window.__card2042Answer || window.__card2042Sent?.length)")
                if mode == 'item':
                    page.get_by_test_id('card-comment-target').wait_for(state='hidden')
                page.wait_for_timeout(3000)
                after = page.evaluate(measure, text)
                page.screenshot(path=str(out / f'app-send-{mode}-{frame_id}.png'))
                results[mode][frame_id] = {'before': before, 'after': after, 'calls': page.evaluate('() => window.__probeScrollCalls')}
                results[mode][frame_id]['passed'] = bool(after['shortBy'] <= 1 and after['text'] and after['text']['visible'])
                (out / 'app-send.json').write_text(json.dumps(results, ensure_ascii=False, indent=2))
            finally:
                page.context.close()
    browser.close()
print(json.dumps(results, ensure_ascii=False, indent=2))
assert all(value['passed'] for group in results.values() for value in group.values()), '작업 이력 조작 결과가 예상과 다름'
