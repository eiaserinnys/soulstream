import json,sys,threading
from pathlib import Path
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from functools import partial
from playwright.sync_api import sync_playwright
from PIL import Image,ImageOps

out=Path(sys.argv[1])
out.mkdir(exist_ok=True,parents=True)
width=int(sys.argv[2])
resume="--from-label" in sys.argv
published=len(sys.argv)>3 and not resume
base=Path(__file__).resolve().parents[2]/'dist-mockups'/Path(__file__).parent.name
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(base)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=sys.argv[3] if published else f'http://127.0.0.1:{server.server_port}/frame.html'
report=json.loads((out/'1440.json').read_text()) if resume else {'errors':[],'actions':[]}
def save():
 target=out/(("published-" if published else "")+str(width)+".json")
 target.write_text(json.dumps(report,ensure_ascii=False,indent=2))
 print(target.read_text()[:1000],flush=True)
with sync_playwright() as pw:
 browser=pw.chromium.launch(args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
 page=browser.new_page(viewport={'width':width,'height':800 if width==1280 else 900},locale='ko-KR',reduced_motion='reduce')
 page.set_default_timeout(6000)
 page.on('response',lambda r:report.setdefault('failed',[]).append(r.url) if r.status>=400 else None)
 page.on('pageerror',lambda e:report['errors'].append(str(e)))
 page.on('console',lambda e:report['errors'].append(e.text) if e.type=='error' else None)
 try:
  report['http']=page.goto(url,wait_until='domcontentloaded').status
  frame=page
  if published:
   page.wait_for_selector('iframe')
   frame=page.locator('iframe').first.element_handle().content_frame()
  def shot(name):
   page.screenshot(path=out/(name+'.png'),timeout=20000)
   report['actions'].append(name)
  def click(name):
   frame.get_by_role('button',name=name,exact=True).first.click()
   report['actions'].append(name)
  loc=frame.locator
  js=frame.evaluate
  def active():
   return js("""()=>{let e=document.activeElement;return e.getAttribute('aria-label')||e.placeholder||e.dataset.cardId||e.innerText.slice(0,22)||e.tagName}""")
  def key(name):
   page.keyboard.press(name)
   page.wait_for_timeout(200)
  def center(el):
   return el.evaluate("""e=>{let r=e.getBoundingClientRect(),t=document.elementFromPoint(r.x+r.width/2,r.y+r.height/2);return {self:e.contains(t),x:r.x,y:r.y,width:r.width,height:r.height}}""")
  def layout():
   return js("""()=>{
    const r=e=>e.getBoundingClientRect(), tags=Array.from(document.querySelectorAll('.hud button:not([hidden])'),r),box=r(document.querySelector('canvas')),pt=window.__constellationProbe
    const overlap=(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom
    return {count:tags.length,overlap:tags.filter((a,i)=>tags.slice(i+1).some(b=>overlap(a,b))).length,covered:tags.filter(a=>pt.points.some(([x,y,z],i)=>z>0&&(pt.index<0||pt.index===i)&&x+box.left>a.left&&x+box.left<a.right&&y+box.top>a.top&&y+box.top<a.bottom)).length,
    outside:tags.filter(a=>a.left<box.left||a.right>box.right||a.bottom>box.bottom).length,
    offset:pt.index>=0?Math.abs(pt.points[pt.index][0]-box.width/2):0,
    heads:Array.from(document.querySelectorAll('.head,.v3-chronicle-toolbar'),e=>[r(e).top,r(e).bottom])}
   }""")
  def audit(name):
   report[name]=js(r"""()=>{
    const small=new Set,blue=new Set,rounded=new Set,shadow=new Set
    for(const e of document.querySelectorAll('body *')){
     if(!e.getClientRects().length)continue
     const c=getComputedStyle(e),k=e.tagName+'.'+String(e.className).split(' ').slice(0,2).join('.')
     if(parseFloat(c.fontSize)<13&&[...e.childNodes].some(n=>n.nodeType===3&&n.textContent.trim()))small.add(k)
     if(parseFloat(c.borderTopLeftRadius)>0)rounded.add(k)
     if(c.boxShadow!=='none')shadow.add(k)
     if(e.closest('[data-state=draft],[data-item-display=reported],[role=checkbox]'))continue
     for(const m of (c.color+' '+c.backgroundColor+' '+c.backgroundImage).matchAll(/rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?/g)){
      if((m[4]===undefined||+m[4]>.05)&&+m[3]>+m[1]+25&&+m[3]>+m[2]+12)blue.add(k+' '+m[0])
     }
    }
    return {small:[...small],blue:[...blue],rounded:[...rounded],shadow:[...shadow]}
   }""")
  def popup(name,el):
   el.wait_for(state='visible')
   page.wait_for_timeout(250)
   report[name]=el.evaluate("""e=>{const s=getComputedStyle(e),r=e.getBoundingClientRect();return {focus:document.activeElement.getAttribute('aria-label')||document.activeElement.tagName,role:e.getAttribute('role'),radius:s.borderRadius,shadow:s.boxShadow,rect:[r.x,r.y,r.right,r.bottom],inside:r.left>=0&&r.right<=innerWidth&&r.top>=0&&r.bottom<=innerHeight}}""")
   report[name]['first']=active()
   shot(name)
   audit(name+'Style')
  def run():
   if width<768:
    loc('.compact').wait_for()
    report['mobile']=[loc('canvas').count(),loc('.compact').inner_text(),loc('.compact a').get_attribute('href')]
    shot('mobile-'+str(width))
    return
   frame.wait_for_selector('.starIndex',timeout=40000)
   frame.wait_for_function('!!window.__constellationClock',timeout=40000)
   js('window.__constellationClock(1)')
   js('document.fonts.ready')
   report['canvas']=loc('canvas').count()
   report['overview']=layout()
   report['overflow']=js('document.body.scrollWidth-innerWidth')
   report['swap']=js('Array.from(document.fonts).filter(f=>f.family==="Pretendard").map(f=>f.display)')
   if not resume:
    if published:
     report['comments']=loc("#pages-review button#toggle").count()
     report['hostComments']=page.locator("#pages-review button#toggle").count()
     report['brokenImages']=js("Array.from(document.images).filter(i=>i.complete&&!i.naturalWidth).length")
    elif width<=820:
     shot('tablet-'+str(width))
     click('카드 패널')
     loc('[data-card-id="star-5"]').first.click()
     page.wait_for_timeout(400)
     report['drawer']=layout()
     shot('drawer-'+str(width))
     key('Escape')
     report['restore']=[active(),loc('aside').count()]
     return
    else:
     shot('pc-'+str(width)+'-overview')
     audit('baseStyle')
     if width==1440:
      ImageOps.pad(Image.open(out/'pc-1440-overview.png'),(1200,630),color='#080B0A').save(Path(__file__).with_name('og.png'))
      report['starts']=js("""()=>['.v3-persistent-task-group-name','.v3-card-summary-number'].map(s=>document.querySelector(s).getBoundingClientRect().x)""")
      report['sorted']=js("""Array.from(document.querySelectorAll('.ledger section'),e=>Array.from(e.querySelectorAll('time'),a=>a.textContent).every((v,i,a)=>!i||a[i-1]>=v))""")
      for side in ['left','right']:
       bar=loc('[data-testid=resize-'+side+']')
       def val():return bar.get_attribute('aria-valuenow')
       sizes=[val()]
       bar.press('ArrowRight')
       sizes.append(val())
       b=bar.bounding_box()
       page.mouse.move(b['x']+4,200)
       page.mouse.down()
       page.mouse.move(b['x']+34,200)
       page.mouse.up()
       sizes.append(val())
       bar.dblclick()
       sizes.append(val())
       report[side]=sizes
      loc('[data-card-id="star-0"]').first.hover()
      popup('question-tip',loc('.v3-persistent-task-tooltip .v3-surface').first)
      page.mouse.move(50,30)
      key('Escape')
      loc('[data-card-id="star-5"]').first.press('Enter')
      page.wait_for_timeout(200)
      report['opened']=active()
      loc('[data-card-close]').press('Enter')
      page.wait_for_timeout(250)
      report['closed']=active()
      report['rowFocus']=js('document.activeElement.dataset.cardId')
      canvas=loc('canvas')
      b=canvas.bounding_box()
      x,y=js('window.__constellationProbe.points[5].slice(0,2)')
      page.mouse.click(b['x']+x,b['y']+y)
      page.wait_for_timeout(250)
      report['star']=js('window.__constellationProbe.index')
      page.mouse.wheel(0,-120)
      page.wait_for_timeout(200)
      report['wheel']=js('window.__constellationProbe.zoom')
    if not loc('[data-card-close]').count():loc('[data-card-id="star-5"]').first.click()
    loc('[data-card-close]').wait_for()
    page.wait_for_timeout(250)
    report['detail']=layout()
    report['heading']=center(loc('[data-card-close]'))
    report['instruction']=js("""()=>{let e=document.querySelector('.tasks .v3-card-bubble-kind strong');return [e?.getBoundingClientRect().x,e?.parentElement.parentElement.querySelector('p')?.getBoundingClientRect().x]}""")
    audit('detailStyle')
    shot(('published-' if published else 'pc-')+str(width)+'-detail')
    report['hold']=center(frame.get_by_role('button',name='보류',exact=True).first)
    click('지시 적기')
    field=loc('.tasks textarea').last
    field.fill('좌표 확인')
    key('Escape')
    report['composerEsc']=active()
    if not loc('.tasks textarea').count():
     click('지시 적기')
     field.fill('좌표 확인')
    field.focus()
    report['composer']=[active(),field.evaluate("e=>[getComputedStyle(e).outlineStyle,getComputedStyle(e.closest('.v3-card-composer-slot')).outlineStyle]")]
    send=loc('.tasks .v3-card-composer-slot button').last
    report['send']=center(send)
    if published:
     shot('published-'+str(width)+'-compose')
     return
    if width==1280:return
    shot('focus')
    send.press('Enter')
    page.wait_for_timeout(250)
    report['sent']=js("""()=>{const r=e=>e?.getBoundingClientRect(),notice=r(document.querySelector('.tasks [role=status]')),row=r([...document.querySelectorAll('.tasks button')].find(e=>e.innerText.trim()==='지시 적기')),label=document.querySelector('.tasks .v3-card-bubble-kind strong'),bubble=label?.parentElement.parentElement.querySelector('p');return {notice:notice?.bottom,row:row?.top,aligned:[r(bubble)?.left,r(label)?.left],text:document.querySelector('.tasks .v3-card-composer-slot')?.innerText}}""")
    report['composerAfter']=active()
    shot('sent')
    previous=loc(".tasks [data-chapter-head]").first
    if previous.count():previous.click()
    report["sent"]["aligned"]=js("""()=>{const el=document.querySelector(".tasks .v3-card-bubble-kind strong");return [el?.getBoundingClientRect().x,el?.parentElement.parentElement.querySelector("p")?.getBoundingClientRect().x]}""")
    loc('.v3-folder-header-actions button').last.click()
    item=frame.get_by_text('검수 대기',exact=True).last
    item.hover()
    report['hover']=item.evaluate("""el=>{const e=el.closest('button,[role=menuitem]')||el;const s=getComputedStyle(e);return [s.backgroundColor,s.color]}""")
    def luminance(rgb):
     import re
     channels=[v/255 for v in map(int,re.findall('[0-9]+',rgb)[:3])]
     return sum(k*(v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4) for k,v in zip([.2126,.7152,.0722],channels))
    low,high=sorted(map(luminance,report['hover']))
    report['contrast']=round((high+.05)/(low+.05),2)
    popup('card-menu',loc('[role=menu]:visible,[role=dialog]:visible,.v3-popup-chrome:visible').last)
    key('Escape')
    report['menuReturn']=active()
    loc('.v3-folder-header-actions button').last.press('Enter')
    item.wait_for()
    report['menuEnter']=active()
    key('Escape')
    js("document.querySelector('[data-chronicle-scroll]').scrollTop=0")
    loc('.tasks [data-chronicle-items] img').first.click()
    popup('evidence',loc('[role=dialog]:visible,dialog:visible').last)
    key('Escape')
    report['imageReturn']=active()
    key('Enter')
    report['imageEnter']=loc('[role=dialog]:visible').count()
    key('Escape')
    first=loc('.ledger .entry').first
    x=first.locator('span').bounding_box()['x']
    first.click()
    report['selectionShift']=first.locator('span').bounding_box()['x']-x
    click('원점')
    report['reset']=js("[window.__constellationProbe.index,document.querySelectorAll('.ledger [aria-current=true]').length,document.querySelectorAll('[data-card-close]').length]")
   tag=loc('.hud [data-card="0"]').first
   report['before']=tag.evaluate("e=>[e.dataset.state,getComputedStyle(e).color]")
   tag.click()
   report['labelClick']=js('window.__constellationProbe.index')
   click('미루기')
   popup('snooze',loc('[role=menu]:visible,[role=dialog]:visible,.v3-popup-chrome:visible').last)
   key('Escape')
   report['snoozeReturn']=active()
   key('Enter')
   report['snoozeEnter']=loc('[role=menu]:visible').count()
   if report['snoozeEnter']:key('Escape')
   frame.get_by_role('button',name='전체 은하',exact=True).last.click()
   page.wait_for_timeout(300)
   report['after']=tag.evaluate("e=>[e.dataset.state,getComputedStyle(e).color]")
   click('원점')
   for title in ['PAS 선택','검색','설정']:
    click(title)
    dialog=loc('dialog[open]')
    popup(title,dialog)
    report[title]['first']=active()
    if title=='검색':
     search=dialog.locator('input')
     start=search.bounding_box()
     report['widths']=[start['width'],dialog.locator('.entry').first.bounding_box()['width']]
     search.fill('없는단어')
     report['zero']=[start['y'],search.bounding_box()['y'],dialog.inner_text()]
    key('Tab')
    report[title]['tab']=active()
    key('Escape')
    report[title]['return']=active()
    click(title)
    page.mouse.click(5,5)
    report[title]['outside']=not dialog.count()
    click(title)
    if title=='검색':
     key('ArrowDown')
     key('Enter')
     frame.wait_for_selector('[data-card-close]')
     report[title]['enter']=js('window.__constellationProbe.index')
     click('원점')
    else:
     target=dialog.locator('[role=switch]' if title=='설정' else 'button').last
     target.press('Enter')
     report[title]['enter']=[active(),target.get_attribute('aria-checked') if dialog.count() else loc('[role=banner]>span').inner_text()]
     if dialog.count():key('Escape')
   preview=loc('.preview')
   report['preview']=preview.inner_text()
   report['chatInitial']=active()
   preview.click()
   field=loc('.dock textarea')
   field.fill('태양 관측\n위성 확인')
   report['chatFocus']=active()
   key('Escape')
   report['chatEsc']=active()
   field.focus()
   shot('chat-edit')
   loc('.dock [data-testid=send-button]').press('Enter')
   page.wait_for_timeout(600)
   report['chat']=js("""()=>{let d=document.querySelector('.dock'),r=s=>d.querySelector(s).getBoundingClientRect();return {text:d.innerText,edge:r('.preview svg').right-r('[data-testid=send-button] svg').right,sizes:[...new Set(Array.from(d.querySelectorAll('p,textarea'),e=>getComputedStyle(e).fontSize))]}}""")
   report['chatAfter']=active()
   shot('chat-open')
   preview.click()
   report['collapsed']=preview.inner_text()
   page.set_viewport_size({'width':820,'height':900})
   loc('.ledger').wait_for(state='detached')
   page.set_viewport_size({'width':1440,'height':900})
   loc('.ledger').wait_for()
   report['resize']=loc('aside').count()
   report['filterBefore']=active()
   searchBox=loc('.ledger input')
   searchBox.fill('검색되지않는세션')
   key('Enter')
   report['filterEnter']=[active(),loc('.ledger .roll').inner_text()]
   key('Escape')
   report['filterEscape']=active()
   searchBox.fill('')
   js("document.querySelector('canvas').dispatchEvent(new Event('webglcontextlost',{cancelable:true}))")
   report['fallback']=[loc('.stageMessage').inner_text(),loc('.controls button:disabled').count()]
   shot('lost')
   click('다시 시도')
   loc('.hud output').wait_for()
   report['retry']=loc('.controls button:enabled').count()
  run()
 finally:
  report['unmocked']=report.get('unmocked',[])+(frame.evaluate('window.__mockupUnmocked') or []) if 'frame' in locals() else None
  save()
  browser.close()
server.shutdown()
