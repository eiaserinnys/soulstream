import json,sys,threading
from pathlib import Path
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from functools import partial
from playwright.sync_api import sync_playwright
from PIL import Image,ImageOps

out=Path(sys.argv[1])
out.mkdir(exist_ok=True,parents=True)
width=int(sys.argv[2])
published=len(sys.argv)>3
base=Path(__file__).resolve().parents[2]/'dist-mockups'/Path(__file__).parent.name
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(base)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=sys.argv[3] if published else f'http://127.0.0.1:{server.server_port}/frame.html'
report={'errors':[],'actions':[]}
def save():
 target=out/('published-check.json' if published else f'{width}.json')
 target.write_text(json.dumps(report,ensure_ascii=False,indent=2))
 print(target.read_text()[:1000],flush=True)
with sync_playwright() as pw:
 browser=pw.chromium.launch(args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
 page=browser.new_page(viewport={'width':width,'height':800 if width==1280 else 900},locale='ko-KR',reduced_motion='reduce')
 page.set_default_timeout(12000)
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
  frame.wait_for_selector('.starIndex')
  frame.evaluate('window.__constellationClock?.(1)')
  frame.evaluate('document.fonts.ready')
  report['probe']=frame.evaluate('window.__constellationProbe')
  report['canvas']=frame.locator('canvas').count()
  report['overflow']=frame.evaluate('document.body.scrollWidth-innerWidth')
  if published:
   report["comments"]=frame.locator("#pages-review button#trigger").count()
   report["hostComments"]=page.locator("#pages-review button#trigger").count()
   report["brokenImages"]=frame.evaluate("Array.from(document.images).filter(i=>i.complete && !i.naturalWidth).length")
  elif width==820:shot('tablet-820')
  else:
   if width==1440:
    shot('pc-1440-overview')
    ImageOps.pad(Image.open(out/'pc-1440-overview.png'),(1200,630),color='#080B0A').save(Path(__file__).with_name('og.png'))
   frame.locator('[data-card-id="star-0"]').first.click()
   frame.wait_for_selector('[data-testid=card-detail]')
   shot('pc-1440-card-detail' if width==1440 else 'pc-1280-detail')
   if width==1440:
    frame.get_by_role('button',name='전체 은하',exact=True).last.click()
    report['answered']=frame.get_by_role('button',name='전체 은하',exact=True).count()==0
    check=frame.locator('.tasks [role=checkbox]').first
    if check.count():
     check.click()
     report['checked']=check.get_attribute('aria-checked')
    for label in ['PAS 선택','검색','설정']:
     click(label)
     if label=='PAS 선택':shot('pc-1440-overlays')
     page.keyboard.press('Tab')
     page.keyboard.press('Escape')
     report[label]=frame.evaluate('document.activeElement.getAttribute("aria-label")')
    frame.locator('.persistent-session-weekly-usage-node').click()
    report['node']=frame.locator('.persistent-session-weekly-usage-node').inner_text()
    frame.locator('.entry').first.click()
    report['session']=frame.evaluate('window.__constellationProbe')
    page.keyboard.press('/')
    frame.locator('dialog .entry').nth(2).click()
    report['search']=frame.evaluate('window.__constellationProbe')
    frame.locator('form.bar input').fill('상태 확인')
    frame.locator('form.bar input').press('Enter')
    report['chat']=frame.locator('.history').inner_text()
    page.set_viewport_size({'width':820,'height':900})
    frame.wait_for_selector('.ledger',state='detached')
    page.set_viewport_size({'width':1440,'height':900})
    frame.wait_for_selector('.ledger')
    report['resize']=frame.locator('aside').count()
    frame.evaluate("document.querySelector('canvas').dispatchEvent(new Event('webglcontextlost',{cancelable:true}))")
    report['fallback']=frame.locator('.hud').inner_text()
    frame.locator('.entry').first.click()
    report['fallbackCard']=frame.locator('[data-testid=card-detail]').count()
 finally:
  report['unmocked']=frame.evaluate('window.__mockupUnmocked') if 'frame' in locals() else None
  save()
  browser.close()
server.shutdown()
