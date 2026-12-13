import math,json,sys,threading,runpy
from pathlib import Path
from http.server import SimpleHTTPRequestHandler,ThreadingHTTPServer
from functools import partial
from playwright.sync_api import sync_playwright


out=Path(sys.argv[1])
out.mkdir(exist_ok=True,parents=True)
width=int(sys.argv[2])

mode=next((x for x in sys.argv[3:] if x.startswith('--')),'')
published=len(sys.argv)>3 and sys.argv[3].startswith('http')
tablet=published and width==820
base=Path(__file__).resolve().parents[2]/'dist-mockups'/Path(__file__).parent.name
class Quiet(SimpleHTTPRequestHandler):
 def log_message(self,*args):pass
server=ThreadingHTTPServer(('127.0.0.1',0),partial(Quiet,directory=str(base)))
threading.Thread(target=server.serve_forever,daemon=True).start()
url=sys.argv[3] if published else f'http://127.0.0.1:{server.server_port}/frame.html'
report= {'errors':[],'actions':[]}
def save():
 target=out/(("published-" if published else "")+(mode[2:]+"-" if mode else "")+str(width)+".json")
 target.write_text(json.dumps(report,ensure_ascii=False,indent=2))
 print(target.read_text()[:1000],flush=True)
with sync_playwright() as pw:
 browser=pw.chromium.launch(args=['--enable-unsafe-swiftshader','--use-angle=swiftshader'])
 height={820:1100,1920:1000}.get(width,900) if mode=='--chat' else (800 if width==1280 else 900)
 page=browser.new_page(viewport={'width':1440 if tablet else width,'height':height},locale='ko-KR',reduced_motion='no-preference' if mode=='--motion' else 'reduce')
 page.set_default_timeout(30000)
 if mode in ('--fixes','--panels','--blocked','--resize'):
  page.add_init_script("""const nativeContext=HTMLCanvasElement.prototype.getContext
   HTMLCanvasElement.prototype.getContext=function(t,...a){
    if(t==='webgl2'&&this.matches('.space>canvas')){
     window.beforeWebGL={dial:document.querySelector('#dial').offsetHeight,corner:document.querySelector('.corner').offsetWidth,labels:document.querySelectorAll('.hud button:not([hidden])').length,
      loading:!!document.querySelector('.stageMessage'),disabled:document.querySelectorAll('.controls button:disabled').length}
    }
    return /webgl/.test(t)&&window.blockGL?null:nativeContext.call(this,t,...a)
   }""")
  if mode in ('--blocked','--panels','--resize'):page.add_init_script('window.blockGL=true')
 page.on('response',lambda r:report.setdefault('failed',[]).append(r.url) if r.status>=400 else None)
 page.on('pageerror',lambda e:report['errors'].append(str(e)))
 page.on('console',lambda e:report['errors'].append(e.text) if e.type=='error' else None)
 try:
  if mode=='--resize':
   url=url.removesuffix('frame.html')+'host.html'
   page.route('**/host.html',lambda route:route.fulfill(content_type='text/html',body='<body style="margin:0"><iframe src="frame.html" style="border:0;width:100%;height:100%"></iframe></body>'))
  report['http']=page.goto(url,wait_until='domcontentloaded').status
  frame=page
  if published or mode=='--resize':
   page.wait_for_selector('iframe')
   if tablet:page.get_by_text('태블릿',exact=True).click()
   frame=page.locator('iframe').first.element_handle().content_frame()
  def shot(name):
   page.screenshot(path=out/(name+'.png'),timeout=20000)
   report['actions'].append(name)
  def click(name):
   frame.get_by_role('button',name=name,exact=True).first.click()
   report['actions'].append(name)
  loc=frame.locator
  js=frame.evaluate
  colors=Path(__file__).with_name('verify-colors.js').read_text()
  def inspect(selector):
   return js(colors,selector)
  prefix=('published-' if published else 'local-')+str(width)
  measure=Path(__file__).with_name('verify-layout.js').read_text()
  def corners(name,selector):
   report[name]=js("""async selector=>Promise.all([...document.querySelectorAll(selector)].filter(i=>i.getClientRects().length).map(async i=>{
    await i.decode()
    const c=document.createElement('canvas'),s=c.width=c.height=64,ctx=c.getContext('2d')
    ctx.drawImage(i,0,0,s,s)
    const white=[[0,0],[0,63],[63,0],[63,63]].filter(([x,y])=>ctx.getImageData(x,y,1,1).data.every(v=>v>245))
    return [i.naturalWidth,i.naturalHeight,white.length,getComputedStyle(i).clipPath]
   }))""",selector)
   assert report[name] and all(w==h and white==0 and clip=='none' for w,h,white,clip in report[name])
  def capture(name):
   page.wait_for_timeout(350)
   shot(prefix+'-'+name)
   report[name]=inspect('body')
   if name!='blocked':report[name].update(js(measure,None))
   print(name,report[name],flush=True)
   r=report[name]
   assert not any(r.get(k) for k in ('blue','small','wrong','cross','collision','core','pairs')),(name,r)

  def focus(name):
   page.wait_for_timeout(150)
   report.setdefault('focus',{})[name]=js("""()=>{const el=document.activeElement
     return [el.tagName,el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText?.trim().slice(0,20),el.className?.toString()?.slice(0,50)]
   }""")
  def search(query):
   page.keyboard.press('/')
   field=loc('.search-box input')
   assert field.evaluate("e=>document.activeElement===e")
   field.fill(query)
   page.keyboard.press('ArrowDown')
   page.keyboard.press('ArrowUp')
   page.keyboard.press('Enter')

  def run():
   checks=runpy.run_path(str(Path(__file__).with_name('verify_fixes.py')))
   if mode=='--resize':
    checks['resize'](frame,page,report,shot,width)
    return
   if mode=='--panels':
    for motion in ('reduce','no-preference'):
     page.emulate_media(reduced_motion=motion)
     checks['panels'](frame,page,report.setdefault(motion,{}),shot,width)
    return
   if mode=='--blocked':
    frame.get_by_text('WebGL 2 화면을 열 수 없습니다.').wait_for()
    capture('blocked')
    assert not loc('.hud button').count() and loc('.controls button:disabled').count()==4
    report['loading']=js("window.beforeWebGL")
    assert report['loading']['loading'] and not report['loading']['labels']
    js("window.blockGL=false")
    click('다시 시도')
    frame.wait_for_function('!!window.__constellationProbe')
    capture('retry')
    assert report['retry']['count']>0
    return
   if width<768:
    frame.get_by_text('Constellation은 데스크톱에서 사용할 수 있습니다.').wait_for()
    shot('mobile')
    return
   if published:
    frame.wait_for_load_state('domcontentloaded')
    print(frame.url,js('document.body.innerText.slice(0,100)'),flush=True)
   loc('.stage canvas').wait_for(state='attached')
   frame.wait_for_function('!!window.__constellationProbe',timeout=40000)
   if mode=='--motion':
    report['playing']=frame.wait_for_function("""()=>{
      const time=window.__constellationProbe.time
      const pause=document.querySelector('#tools [aria-label="정지"]:enabled')
      if(time>0 && pause){pause.click();return time}
    }""").json_value()
    loc('#tools [aria-label="재생"]').wait_for()
    report['actions'].append('정지')
   js('window.__constellationClock(1)')
   js('document.fonts.ready')
   if published:
    frame.wait_for_selector('#pages-review button#toggle')
    report['comments']=loc('#pages-review button#toggle').count()
    assert report['comments']==1 and loc('#pages-review button#toggle').is_visible()
   report['frameWidth']=js('innerWidth')
   assert report['frameWidth']==width
   if mode=='--chat':
    checks['chat'](frame,page,report,shot)
    return
   if width<=820:
    report['metadata']=loc('.ledger small').evaluate_all('''rows=>rows.map(e=>{
      const s=getComputedStyle(e)
      return [e.offsetHeight,parseFloat(s.lineHeight),s.textOverflow,s.whiteSpace]
    })''')
    assert report['metadata'] and all(h==line and style=='ellipsis' and wrap=='nowrap' for h,line,style,wrap in report['metadata'])
   if mode=='--fixes':
    checks['fixes'](frame,page,report,shot)
    return
   if mode in ('--settings','--review'):
    click('PAS 선택')
    loc('.sessionPicker img').first.wait_for()
    corners('portraits','.sessionPicker img')
    page.keyboard.press('Escape')
    loc('.sessionPicker').wait_for(state='hidden')
    focus('PAS 선택 닫기')
    scan=runpy.run_path(str(Path(__file__).with_name('verify_settings.py')))['inspect_settings']
    scan(frame,page,report,out,prefix,inspect)
    focus('설정 닫기')
    if mode=="--settings":return
   report['float']=js("""()=>{
    const r=s=>document.querySelector(s).getBoundingClientRect()
    const c=r('.stage canvas'),l=r('.index'),u=r('.usage')
    return [c.width===innerWidth&&c.height===innerHeight,l.left,l.top,innerHeight-u.bottom,u.top-l.bottom,getComputedStyle(document.querySelector('.pc-log')).maskImage]
   }""")
   assert not loc('.tasks').count() and loc('.corner').is_visible()
   report['fonts']=js("""['i','b'].map(k=>getComputedStyle(document.querySelector('.hud .lbl '+k)).fontFamily)""")
   assert 'IBM Plex Mono' in report['fonts'][0] and 'Pretendard' in report['fonts'][1]
   assert report['float'][0] and min(report['float'][1:5])>=12 and 'gradient' in report['float'][5]
   capture('overview')
   if mode=='--overview':return
   if mode in ('--review','--search'):
    checks['search_width'](frame,report,'overview',lambda:capture('search'))
    click('카드 패널')
    capture('tasks')
    checks['search_width'](frame,report,'default',lambda:capture('panel-search'))
    loc('[data-card-id="star-5"]').first.click()
    capture('detail')
    checks['search_width'](frame,report,'detail')
    checks['check_search_widths'](report)
    if mode=='--search':return
    loc('.pas-chat textarea').click()
    loc('.pas-chat.is-open').wait_for()
    capture('panel-chat')
    report['chatGap']=js("document.querySelector('.pas-chat').getBoundingClientRect().top-8-document.querySelector('#tools').getBoundingClientRect().bottom")
    assert report['chatGap']==6,report['chatGap']
    page.keyboard.press('Escape')
    loc('.pas-chat.is-open').wait_for(state='detached')
    loc('[data-chronicle-tree-toggle]').click()
    loc('[data-chronicle-session="5-0"]').click()
    capture('session')
    loc('.conversation textarea').fill('검증 기록')
    loc('.conversation [data-testid=send-button]').click()
    loc('.conversation').get_by_text('추가 지시를 받았습니다.',exact=False).first.wait_for()
    return
   if mode=='--motion':
    checks['chat'](frame,page,report,shot)
    report['frames']=[js(measure,1+n*.1) for n in range(16)]
    loc('.ledger .entry').first.click()
    page.wait_for_timeout(700)
    report['frames']+=[js(measure,1+n*.1) for n in range(16)]
    assert min(r['count'] for r in report['frames'][16:])==4
    for a,b in zip(report['frames'],report['frames'][1:]):
     if a['index']!=b['index']:continue
     for i in a['offsets'].keys() & b['offsets'].keys():
      assert math.dist(a['offsets'][i],b['offsets'][i])<40,(i,a,b)
    assert all(r['count'] and not any(r[k] for k in ('wrong','cross','collision','core','pairs')) for r in report['frames'])
    return
   pas=loc('.pas-chat textarea')
   pas.click()
   capture('chat')
   pas.fill('성단을 확인해 줘')
   page.keyboard.press('Enter')
   loc('.pas-chat').get_by_text('성단을 확인해 줘',exact=True).wait_for()
   page.keyboard.press('Escape')
   assert not loc('.pas-chat.is-open').count()
   focus('PAS 대화 닫기')
   click('사용량')
   assert not loc('.usage').count()
   click('사용량')
   click('목록 접기')
   click('목록 열기')
   loc('.ledger input').fill('궤도 위성')
   loc('.ledger .entry').click()
   capture('session')
   assert loc('.identity strong').inner_text()=='궤도 위성 레이블 배치'
   assert loc('.locked').count()>=2 and not loc('.pc-log').is_visible()
   loc('.conversation textarea').fill('경로를 다시 비교해 주세요.')
   loc('.conversation [data-testid=send-button]').click()
   loc('.conversation').get_by_text('추가 지시를 받았습니다.',exact=False).first.wait_for()
   capture('sent')
   assert '경로를 다시 비교' not in loc('.pas-chat').inner_text()
   loc('.back').click()
   capture('detail')
   loc('[data-chronicle-tree-toggle]').click()
   loc('[data-chronicle-session="5-0"]').click()
   loc('.conversation').get_by_text('경로를 다시 비교해 주세요.',exact=True).first.wait_for()
   loc('.back').click()
   tag=loc('.lbl[data-session]:not([data-session="-1"]):visible').first
   j=int(tag.get_attribute('data-session'))
   tag.click()
   assert loc('.conversation').is_visible() and js('window.__constellationProbe.moon')==j
   loc('.back').click()
   xy=js("window.__constellationProbe.moons[0].slice(0,2)")
   loc('.stage canvas').click(position=dict(zip(('x','y'),xy)))
   loc('.conversation').wait_for()
   assert js('window.__constellationProbe.moon')==0
   click('패널 닫기')
   click('카드 패널')
   capture('tasks')
   click('모두 읽음')
   loc('[data-card-id="star-5"]').first.click()
   loc('[data-card-close]').wait_for()
   js("document.querySelector('[data-chronicle-scroll]').scrollTop=0")
   loc('.tasks [data-chronicle-items] img').first.click()
   loc('[role=dialog]:visible,dialog:visible').last.wait_for()
   focus('증거 열기')
   corners('evidence','[role=dialog] img')
   shot(prefix+'-evidence')
   page.keyboard.press('Escape')
   focus('증거 닫기')
   loc('[data-card-close]').click()
   click('접기')
   page.keyboard.press('/')
   loc('.search-box input').fill('WebGL')
   page.keyboard.press('Escape')
   assert not loc('.matches').count()
   focus('검색 닫기')
   search('WebGL')
   assert loc('.identity strong').inner_text()=='WebGL 은하 셰이더 보정'
   assert js('window.__constellationProbe.index')==6
   click('원점')
   assert not loc('.tasks').count()
   search('301')
   frame.get_by_role('button',name='전체 은하',exact=True).last.click()
   page.wait_for_timeout(350)
   click('원점')
   if not loc('.ledger').count():click('목록 열기')
   xy=js("window.__constellationProbe.points.at(-1).slice(0,2)")
   loc('.stage canvas').click(position=dict(zip(('x','y'),xy)))
   capture('pasFocus')
   assert js("window.__constellationProbe.index===window.__constellationProbe.points.length-1")
   click('원점')
   pas.click()
   loc('.ledger input').click()
   assert not loc('.pas-chat.is-open').count()
   if width==1440:
    xy=js("window.__constellationProbe.points[5].slice(0,2)")
    loc('.stage canvas').click(position=dict(zip(('x','y'),xy)))
    loc('[data-card-close]').wait_for()
    click('지시 적기')
    loc('.tasks textarea').last.fill('좌표 확인')
    capture('compose')
   report['sessionRoutes']=['목록','카드 상세','이름표','위성','검색']
  run()
  report['brokenImages']=js("Array.from(document.images).filter(i=>i.complete&&!i.naturalWidth).length")
 finally:
  report['unmocked']=report.get('unmocked',[])+(frame.evaluate('window.__mockupUnmocked') or []) if 'frame' in locals() else None
  save()
  browser.close()
server.shutdown()
assert report['http']==200 and not report['errors'] and not report['unmocked'] and not report.get('failed') and not report['brokenImages']
