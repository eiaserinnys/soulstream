def panels(frame, page, report, shot, width):
    loc = frame.locator
    loc('[aria-label="카드 패널"]').click()
    results = report["panels"] = {}

    def record(label):
        page.wait_for_timeout(120)
        results[label] = frame.evaluate("""()=>{
          const get=s=>document.querySelector(s), rect=e=>e.getBoundingClientRect()
          const parts=['.ledger','.tasks','#tools','.search-box','.pas-chat form']
          const overlaps=parts.flatMap((s,i)=>parts.slice(i+1).filter(t=>{
            const a=rect(get(s)),b=rect(get(t))
            return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top
          }).map(t=>[s,t]))
          const input=get('.search-box input'),ctx=document.createElement('canvas').getContext('2d')
          ctx.font=getComputedStyle(input,'::placeholder').font
          const sizes=['left','right'].map(k=>{
            const e=get('[data-testid=resize-'+k+']')
            return [rect(e.parentElement).width,...['now','max'].map(s=>+e.getAttribute('aria-value'+s))]
          })
          return {overlaps,sizes,search:input.clientWidth,needed:ctx.measureText(input.placeholder).width,
            overflow:get('#tools').scrollWidth-get('#tools').clientWidth}
        }""")

    record("default")
    for side, delta in [("right", -260), ("left", 200)]:
        bar = loc("[data-testid=resize-" + side + "]")
        b = bar.bounding_box()
        x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + delta, y, steps=3)
        page.mouse.up()
        record(side)
    if width in (1180, 1440):
        shot(str(width) + "-max")
    for name, r in results.items():
        assert not r["overlaps"] and r["search"] >= r["needed"] and not r["overflow"], (name, r)
        assert r["sizes"][1][0] >= 340 and all(abs(w - now) < 1 and now <= limit for w, now, limit in r["sizes"]), r
    assert all(abs(w - limit) < 1 for w, _, limit in results["left"]["sizes"]), results


def fixes(frame, page, report, shot):
    loc, js = frame.locator, frame.evaluate

    def click(name):
        loc('[aria-label="' + name + '"]').first.click()

    def reticle():
        return js("""()=>[...document.querySelectorAll('.reticle')].filter(e=>e.style.display!=='none').map(e=>{
          const stroke=e.querySelector('.brackets'),style=getComputedStyle(stroke)
          const line=parseFloat(style.strokeWidth)*(style.vectorEffect==='non-scaling-stroke'?1:stroke.getScreenCTM().a)
          return [line,...[...e.querySelectorAll('.echo')].map(t=>t.getScreenCTM().e-stroke.getScreenCTM().e)]
        })""")

    def header(selector):
        buttons = loc(selector + " button:visible")
        buttons.first.focus()
        items = []
        for i in range(buttons.count()):
            if i:
                page.keyboard.press("Tab")
            items.append(
                buttons.nth(i).evaluate("""e=>{
              const r=e.querySelector('svg').getBoundingClientRect()
              return [e.getAttribute('aria-label')||e.innerText,r.x,r.y,r.width,document.activeElement===e]
            }""")
            )
        return items

    r = report["fixes"] = {}
    r["overview"] = reticle()
    r["dial"] = [js("window.beforeWebGL.dial"), loc("#dial").evaluate("e=>e.offsetHeight")]
    click("PAS 뷰")
    r["pas"] = reticle()
    shot("pas-focus")
    click("원점")
    click("카드 패널")
    r["tasks"] = header(".taskList .head")
    loc('[data-card-id="star-2"]').first.click()
    r["detail"] = header(".v3-chronicle-toolbar")
    r["focused"] = reticle()
    loc("[data-card-close]").click()
    page.wait_for_timeout(100)
    page.keyboard.press("Escape")
    page.wait_for_timeout(100)
    r["escape"] = js('document.activeElement.getAttribute("aria-label")')
    loc('.ledger .entry[data-group="1"]').first.press("Enter")
    page.wait_for_timeout(200)
    r["meta"] = loc(".identity p").evaluate(
        """e=>[...e.children].slice(1).map((t,i)=>t.getBoundingClientRect().left-e.children[i].getBoundingClientRect().right)"""
    )
    r["focus"] = loc(".back").evaluate("""e=>{const t=document.createRange();t.selectNodeContents(e.lastChild)
      return [e===document.activeElement,e.getBoundingClientRect().right-t.getBoundingClientRect().right]}""")
    r["review"] = js("""()=>{const get=s=>document.querySelector(s)
      return [getComputedStyle(get('.ledger [aria-current=true] span'),'::before').backgroundColor,
        ...['.identity p :last-child','.hud .lbl[data-session="0"]','.legend [data-state=review]'].map(s=>get(s)&&getComputedStyle(get(s)).color)]}""")
    shot("review-session")
    r["session"] = header(".conversation .head")
    click("패널 닫기")
    page.wait_for_timeout(200)
    chat(frame, page, r, shot)
    log = loc(".pc-log").bounding_box()
    x, y = log["x"] + log["width"] / 2, log["y"] + 15
    before = loc("#dial").inner_text()
    page.mouse.move(x, y)
    page.mouse.down()
    page.mouse.move(x + 90, y)
    page.mouse.up()
    page.wait_for_timeout(200)
    r["drag"] = before != loc("#dial").inner_text()
    page.mouse.wheel(0, -300)
    page.wait_for_timeout(300)
    r["wheel"] = js("window.__constellationProbe.zoom")
    page.keyboard.press("Escape")
    click("원점")
    click("확대")
    click("확대")
    point = js("""()=>{const r=document.querySelector('.pc-log').getBoundingClientRect()
      return window.__constellationProbe.points.slice(0,-1).map(([x,y,z],i)=>[x,y,z,i]).find(([x,y,z])=>z>0&&x>r.left&&x<r.right&&y>r.top&&y<r.bottom)}""")
    x, y, _, i = point
    page.mouse.click(x, y)
    page.wait_for_timeout(300)
    r["star"] = [i, js("window.__constellationProbe.index"), loc(".pas-chat.is-open").count()]
    print(r, flush=True)
    for name in ("overview", "focused", "pas"):
        assert r[name] and all(line == 1 and 1 <= cold <= 2 and -2 <= hot <= -1 for line, hot, cold in r[name]), name
    assert r["dial"][0] == r["dial"][1] and r["escape"] == "카드 패널"
    assert len(r["meta"]) == 3 and min(r["meta"]) > 0 and max(r["meta"]) - min(r["meta"]) < 1
    assert r["focus"][0] and r["focus"][1] >= 4 and len(set(r["review"])) == 1
    for name in ("tasks", "detail", "session"):
        items = r[name]
        assert all(t[-1] for t in items) and all(a[1] < b[1] for a, b in zip(items, items[1:])), items
        assert items[-1][0] in ("패널 닫기", "접기") and items[-1][3] == 16
        assert all(abs(a - b) <= 1 for a, b in zip(items[-1][1:3], r["tasks"][-1][1:3]))
    assert r["tasks"][-1][1] - r["tasks"][0][1] == 40
    assert r["drag"] and r["wheel"] > 1 and r["star"] == [i, i, 0]


def chat(frame, page, r, shot):
    loc, js = frame.locator, frame.evaluate

    def labels():
        return js("""()=>{const box=document.querySelector('.pas-chat').getBoundingClientRect()
          const rows=[...document.querySelectorAll('.hud .lbl:not([hidden])')]
          return [rows.length,rows.filter(e=>{const r=e.getBoundingClientRect()
            return r.left<box.right+8&&r.right>box.left-8&&r.top<box.bottom+8&&r.bottom>box.top-8}).length]}""")

    r["closed"] = labels()
    loc(".pc-msg:last-child .pc-bubble").click()
    page.wait_for_timeout(200)
    r["opened"] = labels()
    r["scroll"] = loc(".pc-log").evaluate(
        """e=>{e.scrollTop=0;return [e.scrollHeight>e.clientHeight,getComputedStyle(e.lastElementChild.firstChild).userSelect]}"""
    )
    shot("chat-expanded-" + str(js("innerWidth")))
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)
    r["restored"] = labels()
    assert r["opened"][1] == 0 and r["closed"][0] == r["restored"][0] and r["scroll"] == [True, "text"]


def resize(frame, page, report, shot, width):
    holder = page.locator("iframe")
    loc = frame.locator
    loc(".pas-chat textarea").fill("검증 중인 초안")
    page.keyboard.press("Escape")
    loc(".index .roll").evaluate("e=>e.scrollTop=150")
    loc('[aria-label="PAS 선택"]').click()
    loc(".sessionPicker").wait_for()
    data = report["resize"] = []
    for width in (width, 820, width):
        holder.evaluate('(e,w)=>e.style.width=w+"px"', width)
        page.wait_for_timeout(350)
        data.append(
            frame.evaluate("""()=>{
       const r=s=>document.querySelector(s).getBoundingClientRect(),t=r('[aria-label="PAS 선택"]'),p=r('.sessionPicker')
       return {width:innerWidth,scroll:document.querySelector('.index .roll').scrollTop,draft:document.querySelector('.pas-chat textarea').value,
         anchor:t.right>p.left&&t.left<p.right&&Math.abs(p.top-t.bottom)<20,within:p.left>=0&&p.right<=innerWidth&&p.bottom<=innerHeight}
     }""")
        )
        if width == 820:
            shot("resize-picker")
    assert all(r["anchor"] and r["within"] and r["scroll"] == 150 and r["draft"] == "검증 중인 초안" for r in data)
