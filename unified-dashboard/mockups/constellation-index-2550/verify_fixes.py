def search_width(frame, report, state, screenshot=None):
    field = frame.locator(".search-box input")
    field.fill("세션")
    frame.locator(".matches button").first.wait_for()
    result = report.setdefault("searchWidths", {})[state] = frame.evaluate("""()=>{
      const get=s=>document.querySelector(s), rect=e=>e.getBoundingClientRect()
      const box=rect(get('.search-box')), bar=get('#tools'), tools=rect(bar), menu=get('.matches'), list=rect(menu)
      const overlaps=[...document.querySelectorAll('.ledger,.fold,.tasks,#tools,.pas-chat.is-open,#pages-review button#toggle')]
        .filter(e=>getComputedStyle(e).visibility==='visible'&&[box,list].some(a=>{
          const b=rect(e)
          return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top
        })).map(e=>e.id||e.className)
      const rows=[...menu.querySelectorAll('button')]
      return {viewport:innerWidth,box:box.width,list:list.width,left:list.left-box.left,
        gap:list.top-box.bottom,endDiff:Math.abs(tools.right-box.right),tools:getComputedStyle(bar).visibility,
        leftGap:box.left-rect(get('.ledger,.fold')).right,
        stacked:tools.top>box.top,overlaps,overflow:menu.scrollWidth-menu.clientWidth,
        rows:rows.map(e=>e.innerText.split('　')[0]),inside:list.left>=0&&list.right<=innerWidth&&list.bottom<=innerHeight}
    }""")
    if screenshot:
        screenshot()
    field.press("Escape")
    frame.locator(".matches").wait_for(state="detached")
    result["restored"] = frame.locator("#tools").is_visible()


def check_search_widths(report):
    for state, r in report["searchWidths"].items():
        w = r["viewport"]
        assert r["inside"] and not r["overlaps"] and not r["overflow"], (state, r)
        assert abs(r["left"]) < 1 and abs(r["list"] - r["box"]) < 1, (state, r)
        assert 5 <= r["gap"] <= 6 and r["leftGap"] >= 0 and r["restored"], (state, r)
        if r["stacked"]:
            assert r["endDiff"] <= 1 and r["tools"] == "hidden", (state, r)
        else:
            assert r["tools"] == "visible", (state, r)
        assert set(r["rows"]) == {"카드", "세션"}, r
        assert r["stacked"] == (w <= (1207 if state == "overview" else 1841)), (state, r)
        if w >= 1440:
            minimum = 540 if state in ("overview", "default", "detail") else (440 if w >= 1920 else 400)
        elif w == 820:
            minimum = 530 if state == "overview" else 320
        else:
            minimum = 450 if w >= 1280 else 380
        if state == "default":
            minimum = {1100: 422, 1280: 504}.get(w, minimum)
        assert r["box"] >= minimum, (state, r)


def panels(frame, page, report, shot, width):
    loc = frame.locator
    search_width(frame, report, "overview")
    loc('[aria-label="카드 패널"]').click()
    results = report["panels"] = {}

    def record(label):
        page.wait_for_timeout(120)
        search_width(frame, report, label)
        results[label] = frame.evaluate("""()=>{
          const get=s=>document.querySelector(s), rect=e=>e.getBoundingClientRect()
          const parts=['.ledger','.fold','.tasks','#tools','.search-box','.pas-chat form'].filter(s=>get(s)?.offsetWidth)
          const overlaps=parts.flatMap((s,i)=>parts.slice(i+1).filter(t=>{
            const a=rect(get(s)),b=rect(get(t))
            return a.left<b.right&&a.right>b.left&&a.top<b.bottom&&a.bottom>b.top
          }).map(t=>[s,t]))
          const input=get('.search-box input'),ctx=document.createElement('canvas').getContext('2d')
          ctx.font=getComputedStyle(input,'::placeholder').font
          const sizes=[...document.querySelectorAll('[data-testid=resize-left],[data-testid=resize-right]')].map(e=>{
            const panel=e.parentElement
            return [rect(panel).width,...['now','max'].map(s=>+e.getAttribute('aria-value'+s)),parseFloat(getComputedStyle(panel).maxWidth)]
          })
          return {overlaps,sizes,search:input.clientWidth,needed:ctx.measureText(input.placeholder).width,
            overflow:get('#tools').scrollWidth-get('#tools').clientWidth}
        }""")

    def drag(side, delta):
        bar = loc("[data-testid=resize-" + side + "]")
        b = bar.bounding_box()
        x, y = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
        page.mouse.move(x, y)
        page.mouse.down()
        page.mouse.move(x + delta, y, steps=3)
        page.mouse.up()

    record("default")
    drag("right", -260)
    record("right")
    drag("left", 200)
    record("left")
    if width in (1180, 1440):
        motion = frame.evaluate("matchMedia('(prefers-reduced-motion: reduce)').matches")
        shot(str(width) + ("-reduce" if motion else "") + "-max")
    frame.get_by_role("button", name="목록 접기").click()
    drag("right", -260)
    record("folded")
    frame.get_by_role("button", name="목록 열기").click()
    record("reopened")
    if width == 1180:
        page.set_viewport_size({"width": 1920, "height": page.viewport_size["height"]})
        record("widened")
        page.set_viewport_size({"width": width, "height": page.viewport_size["height"]})
        record("narrowed")
    loc('[aria-label="카드 패널"]').click()
    check_search_widths(report)
    if width in (1440, 1536, 1841):
        assert results["right"]["sizes"][-1][0] == 520, results["right"]
    for name, r in results.items():
        assert not r["overlaps"] and r["search"] >= r["needed"] and not r["overflow"], (name, r)
        sizes = r["sizes"]
        assert len(sizes) == (1 if name == "folded" else 2) and sizes[-1][0] >= 340, (name, r)
        assert all(abs(w - now) < 1 and now <= limit and abs(limit - css) < 0.01 for w, now, limit, css in sizes), (name, r)
        if name in ("left", "folded"):
            assert all(abs(w - css) < 1 for w, _, _, css in sizes), (name, r)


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
    r["corner"] = [js("window.beforeWebGL.corner"), loc(".corner").evaluate("e=>e.offsetWidth")]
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
    assert r["corner"][0] == r["corner"][1], r["corner"]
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
          return [rows.map(e=>e.querySelector('i').textContent),rows.filter(e=>{const r=e.getBoundingClientRect()
            return r.left<box.right+8&&r.right>box.left-8&&r.top<box.bottom+8&&r.bottom>box.top-8}).length]}""")

    width, height = js("[innerWidth,innerHeight]")
    expected = {(1440, 900): 2, (820, 1100): 4, (1920, 1000): 4}.get((width, height))
    initial = js("matchMedia('(prefers-reduced-motion: reduce)').matches")
    for motion in ("reduce", "no-preference"):
        page.emulate_media(reduced_motion=motion)
        for source, selector in (("input", ".pas-chat textarea"), ("bubble", ".pc-msg:last-child .pc-bubble")):
            js("window.__constellationClock(1)")
            data = r[motion + "-" + source] = {"closed": labels()[0]}
            ticks = loc(".sensor").get_attribute("d")
            js("""()=>{
              const dock=document.querySelector('.pas-chat'),form=dock.querySelector('form')
              const top=()=>form.getBoundingClientRect().top
              window.formTops=[top()]
              dock.addEventListener('focusin',()=>{
                const sample=()=>{
                  window.formTops.push(top())
                  if(window.formTops.length<21) requestAnimationFrame(sample)
                }
                requestAnimationFrame(sample)
              },{once:true})
            }""")
            loc(selector).click()
            loc(".pas-chat.is-open").wait_for()
            data["opened"], data["edge"] = labels()
            data["headerGap"] = js("""()=>{
              const rect=s=>document.querySelector(s).getBoundingClientRect()
              return Math.min(rect('.pas-chat').top-8,rect('.sensor').top)-Math.max(rect('#tools').bottom,rect('.search-box').bottom)
            }""")
            frame.wait_for_function("window.formTops.length===21")
            data["tops"] = js("[...new Set(window.formTops)]")
            data["ticks"] = bool(ticks) and ticks == loc(".sensor").get_attribute("d")
            js("window.__constellationClock(1)")
            data["redrawn"] = labels()[0]
            data["scroll"] = loc(".pc-log").evaluate("""e=>{
              const box=e.getBoundingClientRect()
              const fits=[...e.children].every(row=>{
                const r=row.getBoundingClientRect()
                return r.height>0 && r.top>=box.top && r.bottom<=box.bottom
              })
              const bottom=e.scrollTop
              e.scrollTop=0
              return {overflow:e.scrollHeight>e.clientHeight,scrolled:bottom>e.scrollTop,fits,
                selectable:getComputedStyle(e.lastElementChild.firstChild).userSelect==='text'}
            }""")
            if source == "input":
                shot(f"chat-expanded-{width}-{motion}")
            page.keyboard.press("Escape")
            loc(".pas-chat.is-open").wait_for(state="detached")
            data["restored"] = labels()[0]
            assert data["opened"] and data["opened"] == data["redrawn"] and not data["edge"], data
            assert expected is None or len(data["opened"]) == expected, data
            assert data["ticks"] and data["headerGap"] >= 0, data
            assert len(data["tops"]) == 1 and data["closed"] == data["restored"], data
            log = data["scroll"]
            assert log["selectable"] and (log["scrolled"] if log["overflow"] else log["fits"]), data
    page.emulate_media(reduced_motion="reduce" if initial else "no-preference")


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
