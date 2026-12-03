from __future__ import annotations

import io
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from PIL import Image
from playwright.sync_api import expect
import card2156_card_open_probe as base
from card2120_desk_fixtures import desk_cards
from card2120_desk_page import UNREAD, detail, note, open_task_list, open_pas, prepare, settled, task_list, workspace
from card2120_desk_probe import CARD_DETAIL, COVERED, TASK_LIST, TASK_SHEET
from settings_toolbar_fakes import open_settings


class StreamHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        messages = [
            (1, {"type": "user_message", "user": "director", "text": "작업 결과를 알려 주세요.", "timestamp": 1790000000}),
            (2, {"type": "assistant_message", "content": "담당 카드의 작업을 마쳤습니다.", "timestamp": 1790000001}),
        ]
        try:
            for number, event in messages:
                self.wfile.write(f"event: {event['type']}\nid: {number}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n".encode())
            self.wfile.write(b'event: history_sync\ndata: {"type":"history_sync","last_event_id":2,"is_live":true,"status":"completed"}\n\n')
            self.wfile.flush()
            while True:
                time.sleep(1)
                self.wfile.write(b': keepalive\n\n')
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass


def start_stream():
    server = ThreadingHTTPServer(("127.0.0.1", 0), StreamHandler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


def luminance(rgb):
    def linear(value):
        v = value / 255
        return v / 12.92 if v <= 0.03928 else ((v + 0.055) / 1.055) ** 2.4
    r, g, b = map(linear, rgb[:3])
    return 0.2126*r + 0.7152*g + 0.0722*b


def metrics(page, ctx):
    row = base.settings(page, ctx, False)
    rows = page.locator('.config-pas-open-on-start')
    measurements = rows.evaluate_all("""rows => rows.map(row => {const r=row.getBoundingClientRect(), label=row.querySelector('label,span').getBoundingClientRect(), sw=row.querySelector('[role=switch]').getBoundingClientRect();
      return {left:r.left,right:r.right,top:r.top,bottom:r.bottom,radius:getComputedStyle(row).borderRadius,labelTop:label.top-r.top,labelBottom:label.bottom-r.top,switchLeft:sw.left,switchRight:sw.right,switchTop:sw.top-r.top};})""")
    first, second = measurements
    assert abs(second['top'] - first['bottom'] - 24) <= 1, measurements
    expected = [488.5, 1207] if ctx['width'] == 1440 else [41, 319]
    assert all(abs(row['left']-expected[0]) <= 1 and abs(row['right']-expected[1]) <= 1 and row['radius'] == '0px' for row in measurements), measurements
    assert abs(second['labelTop']) <= 1 and abs(second['labelBottom']-22) <= 1 and abs(second['switchTop']) <= 1, measurements
    assert abs(second['switchLeft']-(1171 if ctx['width']==1440 else 283)) <= 1, measurements
    track = row.get_by_role('switch').bounding_box()
    knob = row.get_by_role('switch').locator('span').bounding_box()
    image = Image.open(io.BytesIO(page.screenshot())).convert('RGB')
    knob_pixel = image.getpixel((round(knob['x']+knob['width']/2), round(knob['y']+knob['height']/2)))
    track_pixel = image.getpixel((round(track['x']+track['width']-5), round(track['y']+track['height']/2)))
    high, low = sorted((luminance(knob_pixel), luminance(track_pixel)), reverse=True)
    ratio = (high+0.05)/(low+0.05)
    if ctx['theme'] == 'dark':
        assert ratio >= 3, (knob_pixel, track_pixel, ratio)
    note(ctx, rows=measurements, knob=knob_pixel, track=track_pixel, contrast=ratio)


def return_to_detail(page):
    page.get_by_test_id('v3-card-session-chat').get_by_role('button', name='채팅 닫기').click()
    expect(workspace(page)).to_have_attribute('data-mobile-view', 'today')
    expect(detail(page)).to_be_visible()


def scroll_roundtrip(page, ctx):
    return_to_detail(page)
    pane = detail(page).locator('.v3-card-panel-scroll')
    current = pane.evaluate('(el) => ({top:el.scrollTop,height:el.scrollHeight,viewport:el.clientHeight})')
    note(ctx, after_return=current)

def home_back(page, ctx):
    base.dashboard(page, ctx, True)
    scroll_roundtrip(page, ctx)


def pas_phone(page, ctx):
    open_pas(page, ctx)
    base.session_routes(page)
    base.enable(page, True)
    open_task_list(page)
    task_list(page).locator('[data-card-id="desk-2120"]').click()
    expect(workspace(page)).to_have_attribute('data-mobile-view', 'chat')
    expect(page.get_by_test_id('v3-card-session-chat')).to_contain_text('담당 카드의 작업을 마쳤습니다.', timeout=30000)
    scroll_roundtrip(page, ctx)


def non_session(page, ctx):
    prepare(page, ctx, desk_cards(), UNREAD, ctx['width'])
    base.session_routes(page)
    page.goto(ctx['base_url']+'/', wait_until='domcontentloaded')
    expect(page.get_by_test_id('v3-global-toolbar')).to_be_visible(timeout=120000)
    base.enable(page, True)
    page.locator('.v3-card-board [data-card-id="desk-2117"] .v3-postit-open').click()
    settled(page)
    expect(workspace(page)).to_have_attribute('data-mobile-view', 'today')


def lang(code, label, tab):
    def run(page, ctx):
        fake = prepare(page, ctx, desk_cards(), UNREAD, ctx['width'])
        fake.preferences['language'] = code
        page.goto(ctx['base_url']+'/', wait_until='domcontentloaded')
        expect(page.get_by_test_id('v3-global-toolbar')).to_be_visible(timeout=120000)
        open_settings(page)
        if ctx['width'] <= 640:
            page.get_by_role('button', name=tab, exact=True).click()
        row = page.get_by_test_id('config-field-row').filter(has_text=label)
        expect(row).to_be_visible()
        row.scroll_into_view_if_needed()
        assert row.get_by_role('switch').is_visible()
        assert page.evaluate('() => document.documentElement.scrollWidth <= innerWidth')
    return run


def sample(page, ctx):
    prepare(page, ctx, desk_cards(), UNREAD, ctx['width'])
    page.route('**/api/sessions/components-review-manuscript/schedules', lambda route: route.fulfill(json={'schedules': []}))
    page.goto(ctx['base_url']+'/components', wait_until='domcontentloaded')
    controls = page.get_by_test_id('components-review-controls')
    controls.evaluate("el => el.setAttribute('data-card2156-target', '')")
    toggle = controls.get_by_role('switch', name='토글')
    expect(toggle).to_be_visible(timeout=120000)
    toggle.scroll_into_view_if_needed()
    if toggle.get_attribute('aria-checked') == 'true':
        toggle.click()
    expect(toggle).to_have_attribute('aria-checked', 'false')
    note(ctx, controls=controls.locator('[role=switch]').count())
    return controls


def component_sample(name):
    def run(page, ctx):
        prepare(page, ctx, desk_cards(), UNREAD, ctx['width'])
        page.route('**/api/sessions/components-review-manuscript/schedules', lambda route: route.fulfill(json={'schedules': []}))
        page.goto(ctx['base_url']+'/components', wait_until='domcontentloaded')
        sample = page.locator('[data-component]').filter(has_text=name).first
        expect(sample).to_be_visible(timeout=120000)
        sample.evaluate("el => el.setAttribute('data-card2156-target', '')")
        toggle = sample.get_by_role('switch').first
        expect(toggle).to_be_visible()
        toggle.scroll_into_view_if_needed()
        note(ctx, sample=name, switches=sample.get_by_role('switch').count())
        return sample
    return run


def chat_waiting(page, ctx):
    held = []
    prepare(page, ctx, desk_cards(), UNREAD, ctx['width'])
    base.session_routes(page)
    page.route('**/api/sessions/desk-session-2120/events**', lambda route: held.append(route))
    page.goto(ctx['base_url']+'/', wait_until='domcontentloaded')
    expect(page.get_by_test_id('v3-global-toolbar')).to_be_visible(timeout=120000)
    base.enable(page, True)
    page.locator('.v3-card-board [data-card-id="desk-2120"] .v3-postit-open').click()
    settled(page)
    note(ctx, held=len(held))


def focus_open(page, ctx):
    base.dashboard(page, ctx, True)
    note(ctx, focus=page.evaluate("() => document.activeElement?.getAttribute('aria-label')"))
    detail(page).get_by_role('tab', name='세션').click()


def add_states(probe):
    probe.state('row-metrics', metrics, widths=[1440,360], themes=['light','dark'], allow=base.SETTINGS_EXISTING)
    probe.state('home-phone-back', home_back, widths=[390], themes=['light'], allow=COVERED+CARD_DETAIL)
    probe.state('pas-phone-back', pas_phone, widths=[390], themes=['light'], allow=COVERED+CARD_DETAIL+TASK_LIST+TASK_SHEET)
    probe.state('non-session-phone', non_session, widths=[390], themes=['light'], allow=COVERED+CARD_DETAIL)
    probe.state('ja', lang('ja','カードを開くと担当セッションのチャットも開く','画面と文字'), widths=[360], themes=['light'], allow=base.SETTINGS_EXISTING)
    probe.state('zh', lang('zh-Hans','打开卡片时同时打开负责会话聊天','外观与阅读'), widths=[360], themes=['light'], allow=base.SETTINGS_EXISTING)
    review_allow = tuple({'rule':rule,'selector':'#root :not([data-card2156-target]):not([data-card2156-target] *)','why':'대상 밖 기존 결함: 컴포넌트 검수 창의 다른 표본'} for rule in ('overlap','contrast'))
    probe.state('bool-components', sample, widths=[1440], themes=['light','dark'], allow=review_allow)
    probe.state('bool-details', component_sample('PersistentSessionDetails / PersistentSessionMonitoring'), widths=[1440], themes=['light','dark'], allow=review_allow)
    probe.state('bool-persistent-tab', component_sample('PersistentSessionsTab 상세'), widths=[1440], themes=['light','dark'], allow=review_allow)
    probe.state('chat-waiting', chat_waiting, widths=[1440], themes=['light'], allow=COVERED+CARD_DETAIL)
    probe.state('focus-open', focus_open, widths=[1440], themes=['light'], allow=COVERED+CARD_DETAIL)
