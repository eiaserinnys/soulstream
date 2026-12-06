from pathlib import Path
import json
import sys
from urllib.parse import quote

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2247_app_head_probe import ROOT, TITLES, open_review
from card2163_app_probe import portrait
from ipad_parity import go_feed
from parity_harness import ensure_sidebar


def focused(page):
    return page.evaluate("""() => {
      const el = document.activeElement;
      return {tag: el?.tagName, label: el?.getAttribute('aria-label'), testId: el?.getAttribute('data-testid')};
    }""")


def inspect_menu(page, ctx, trigger, menu, close_label):
    trigger.click()
    expect(menu).to_be_visible()
    page.screenshot(path=str(Path(ctx['out']) / f"{ctx['name']}-{ctx['width']}-open.png"))
    result = {'firstFocus': focused(page)}
    page.keyboard.press('Tab')
    result['afterTab'] = focused(page)
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    result['escapeClosed'] = not menu.is_visible()
    result['focusAfterEscape'] = focused(page)
    if menu.is_visible():
        menu.get_by_role('button', name=close_label, exact=True).click()
    trigger.click()
    expect(menu).to_be_visible()
    close = menu.get_by_role('button', name=close_label, exact=True)
    close.focus()
    page.keyboard.press('Enter')
    page.wait_for_timeout(300)
    result['enterClosed'] = not menu.is_visible()
    result['focusAfterEnter'] = focused(page)
    (Path(ctx['out']) / f"{ctx['name']}-{ctx['width']}.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')


def card_status(page, ctx):
    open_review(page, ctx, f"section=cardDesk&safeArea=fixture&scene=running&headerTitle={quote(TITLES['short'])}")
    header = page.get_by_test_id('card-detail-header').filter(visible=True).first
    inspect_menu(page, ctx, header.get_by_role('button', name='상태 변경', exact=True), page.get_by_test_id('card-status-menu').filter(visible=True).first, '상태 메뉴 닫기')


def open_folder(page, ctx):
    title = TITLES['short']
    open_review(page, ctx, f"section=entryShell&safeArea=fixture&folderTitle={quote(title)}")
    if ctx['width'] == 390:
        page.get_by_test_id('phone-tab-FolderTab').click()
        page.get_by_text('전체 폴더', exact=True).filter(visible=True).first.click()
        scope = page
    else:
        ensure_sidebar(page, ctx['width'])
        scope = page.get_by_test_id('sidebar-main-list').filter(visible=True).last
    scope.get_by_text(title, exact=True).filter(visible=True).first.click()
    page.wait_for_timeout(1000)


def folder_menu(page, ctx):
    open_folder(page, ctx)
    inspect_menu(page, ctx, page.get_by_role('button', name='폴더 메뉴', exact=True).filter(visible=True).first,
                 page.get_by_test_id('entry-shell-os-alert-harness').filter(visible=True).first, '취소')


def chat_menu(page, ctx):
    title = '공개 예시 세션 10'
    open_review(page, ctx, f"section=entryShell&safeArea=fixture&sessionTitle={quote(title)}")
    go_feed(page, 'phone' if ctx['width'] == 390 else 'ipad')
    page.get_by_text(title, exact=True).filter(visible=True).first.click()
    page.wait_for_timeout(1000)
    inspect_menu(page, ctx, page.get_by_role('button', name='세션 메뉴', exact=True).filter(visible=True).last,
                 page.get_by_test_id('entry-shell-os-alert-harness').filter(visible=True).first, '취소')


def folder_edit(page, ctx):
    open_folder(page, ctx)
    button = page.get_by_test_id('task-workspace-tablet-title-read').filter(visible=True).first
    button.click()
    field = page.get_by_test_id('task-workspace-tablet-title').filter(visible=True).first
    expect(field).to_be_visible()
    page.screenshot(path=str(Path(ctx['out']) / f"{ctx['name']}-{ctx['width']}-open.png"))
    result = {'firstFocus': focused(page)}
    before = field.input_value()
    page.keyboard.press('Enter')
    result['enterInsertedNewline'] = field.input_value() != before and '\n' in field.input_value()
    page.keyboard.press('Escape')
    page.wait_for_timeout(300)
    result['escapeClosed'] = not field.is_visible()
    result['focusAfterEscape'] = focused(page)
    if field.is_visible():
        page.keyboard.press('Tab')
    result['focusAfterTab'] = focused(page)
    (Path(ctx['out']) / f"{ctx['name']}-{ctx['width']}.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')


def adjacent(page, ctx):
    open_review(page, ctx, 'section=tabletPanes&overlay=card-with-chat&safeArea=fixture')
    card = page.get_by_test_id('card-detail-title').filter(visible=True).first
    chat = page.get_by_test_id('tablet-chat-title').filter(visible=True).last
    expect(card).to_be_visible()
    expect(card).not_to_have_text('카드')
    expect(chat).to_be_visible()
    c, s = card.bounding_box(), chat.bounding_box()
    assert c and s and abs(c['y'] - s['y']) <= 1, (c, s)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('https://public-fixture.invalid/api/agents/*/portrait', portrait)
        context.route('https://example.com/**', lambda route: route.fulfill(status=204))
    probe.before_page(setup)
    for name, run in [('card-status', card_status), ('folder-menu', folder_menu), ('chat-menu', chat_menu)]:
        probe.state(name, run, widths=[390, 1210], themes=['light'])
    probe.state('folder-edit', folder_edit, widths=[1210], themes=['light'])
    probe.state('adjacent-card-chat', adjacent, widths=[1210], themes=['light'])
