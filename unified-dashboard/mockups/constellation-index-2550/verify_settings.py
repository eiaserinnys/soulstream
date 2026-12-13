from io import BytesIO
from PIL import Image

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
    detail = frame.locator('.config-detail')
    checks = report['tabs'] = []
    switches = report['switches'] = []
    for index in range(items.count()):
        item = items.nth(index)
        name = item.inner_text().strip()
        item.click()
        page.wait_for_timeout(400)
        detail.locator('[data-slot=frame-loading]:visible').first.wait_for(state='hidden')
        text = detail.inner_text()
        result = audit('.config-dialog')
        result.update(name=name, active=item.get_attribute('aria-current'), heading=detail.locator('h2').first.inner_text(),
                      failures=[line for line in text.splitlines() if any(word in line for word in ('불러오지 못','불러오기 실패','불러올 수 없','501','다시 시도','오류가 발생'))],
                      broken=frame.evaluate('Array.from(document.images).filter(i=>i.complete&&!i.naturalWidth).length'))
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
    page.keyboard.press('Escape')
    frame.locator('.config-dialog').wait_for(state='hidden')
    print(report['picker'], switches,flush=True)
    assert len(checks)==25 and all(t['active']=='page' for t in checks)
    assert {s['on'] for s in switches}=={True, False} and all(s['contrast']>=3 for s in switches)
    assert all(not t['blue'] and not t['small'] and t['minimum']>=13 for t in [report['picker'],*checks])
    assert all(not t['failures'] and not t['broken'] for t in checks)
