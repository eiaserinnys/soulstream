from io import BytesIO
from PIL import Image
from playwright.sync_api import expect

def luminance(rgb):
    values = [channel / 255 for channel in rgb]
    return sum(k * (v / 12.92 if v <= .04045 else ((v + .055) / 1.055) ** 2.4)
               for k, v in zip((.2126, .7152, .0722), values))

def inspect_settings(frame, page, report, out, prefix, audit):
    def capture(name):
        data = page.screenshot(path=out / f'{prefix}-{name}.png', timeout=20000)
        return Image.open(BytesIO(data)).convert('RGB')

    frame.locator('[aria-label="PAS 선택"]').click()
    frame.wait_for_function("document.activeElement.matches('.sessionPicker [aria-current=true]')")
    page.wait_for_timeout(300)
    report['picker'] = audit('.sessionPicker')
    capture('pas')
    page.keyboard.press('Escape')
    frame.locator('.sessionPicker').wait_for(state='hidden')
    frame.locator('[aria-label="설정"]').click()
    items = frame.locator('.config-category-item')
    items.first.wait_for()
    report['settingsFocus'] = frame.evaluate("""()=>{const el=document.activeElement
      return [el.tagName,el.getAttribute('aria-label')||el.innerText?.trim().slice(0,20)]}""")
    detail = frame.locator('.config-detail')
    def inspect_dialog():
        text = detail.inner_text()
        result = audit('.config-dialog')
        result.update(failures=[line for line in text.splitlines() if any(word in line for word in
                      ('불러오지 못','불러오기 실패','불러올 수 없','501','다시 시도','오류가 발생'))],
                      broken=frame.evaluate('Array.from(document.images).filter(i=>i.complete&&!i.naturalWidth).length'))
        return result

    checks = report['tabs'] = []
    switches = report['switches'] = []
    for index in range(items.count()):
        item = items.nth(index)
        name = item.inner_text().strip()
        item.click()
        page.wait_for_timeout(400)
        detail.locator('[data-slot=frame-loading]:visible').first.wait_for(state='hidden')
        result = inspect_dialog()
        result.update(name=name, active=item.get_attribute('aria-current'), heading=detail.locator('h2').first.inner_text())
        checks.append(result)
        if name in ('카드 실행','모델 카탈로그'):
            switch = detail.locator('[role=switch]:visible').first
            switch.scroll_into_view_if_needed()
            box = switch.bounding_box()
            image = capture(str(index))
            x, y = box['x'], int(box['y'] + box['height']/2)
            on = switch.get_attribute('aria-checked') == 'true'
            bg = image.getpixel((int(x-6), y))
            track = image.getpixel((int(x + (5 if on else box['width']-5)), y))
            a, b = sorted(map(luminance, (bg, track)))
            switches.append(dict(name=name, on=on, background=bg, track=track, contrast=round((b+.05)/(a+.05), 2)))
        elif result['failures'] or name in ('영구 세션 기본 모델','요약','세션 통계','AI 연결과 사용량','MCP','반복 작업','에이전트'):
            capture(str(index))
        print(index, name, {k:v for k,v in result.items() if v and k not in ('name','heading','active','minimum')},flush=True)
    actions = report['settingsActions'] = {}

    def record(name, **values):
        page.wait_for_timeout(400)
        capture(name)
        actions[name] = {**inspect_dialog(), **values}
        print(name, values, actions[name]['failures'], flush=True)

    items.get_by_text('영구 에이전트 세션', exact=True).click()
    detail.get_by_text('새마음 관제', exact=True).first.click()
    story = detail.get_by_test_id('session-story-settings-content')
    story.locator('[data-slot=session-story-body], [role=alert]').first.wait_for()
    story.evaluate("e=>e.scrollIntoView({block:'start'})")
    record('story', loaded=bool(story.locator('[data-slot=session-story-body]').all_inner_texts()))

    items.get_by_text('세션 통계', exact=True).click()
    bar = detail.locator('button.usage-stats-chart-column:enabled:has(.usage-stats-stack)').last
    date = bar.get_attribute('aria-label')
    bar.click()
    detail.locator('.usage-stats-input-total, .usage-stats-error-content').first.wait_for()
    detail.evaluate('e=>e.scrollTop=e.scrollHeight')
    record('day', date=date, selected=detail.locator('.usage-stats-chart-column[aria-pressed=true]').count(),
           total=detail.locator('.usage-stats-input-total').all_inner_texts())

    items.get_by_text('AI 연결과 사용량', exact=True).click()
    expand = detail.get_by_label('계정 펼치기', exact=True).first
    expand.click()
    page.wait_for_timeout(500)
    if not frame.locator('.config-dialog').count():
        capture('account')
        raise AssertionError('계정 펼치기 후 설정창 사라짐')
    switch = detail.get_by_test_id('claude-central-receive-switch')
    switch.wait_for()
    before = switch.get_attribute('aria-checked')
    record('account', receive=before)
    switch.click()
    expect(switch).to_be_enabled()
    expect(switch).to_have_attribute('aria-checked', 'false' if before == 'true' else 'true')
    after = switch.get_attribute('aria-checked')
    record('central', receive=after)
    detail.get_by_label('계정 접기', exact=True).first.click()
    switch.wait_for(state='hidden')
    expand.wait_for()
    record('collapsed')
    assert actions['story']['loaded'] and actions['day']['selected']==1 and actions['day']['total']
    assert {before, after}=={'true','false'}
    page.keyboard.press('Escape')
    frame.locator('.config-dialog').wait_for(state='hidden')
    print(report['picker'], switches,flush=True)
    assert len(checks)==25 and all(t['active']=='page' for t in checks)
    assert {s['on'] for s in switches}=={True, False} and all(s['contrast']>=3 for s in switches)
    checks = [*checks, *actions.values()]
    assert all(not t['blue'] and not t['small'] and t['minimum']>=13 for t in [report['picker'],*checks])
    assert all(not t['failures'] and not t['broken'] for t in checks)
