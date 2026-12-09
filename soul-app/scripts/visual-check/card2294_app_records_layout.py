"""카드 #2294 앱 B6 반려 4건의 배치 단언: 날짜 단추, 기기 줄 높이, 글 폭 단추, 폴더 많을 때 이메일 문구.

card2294_app_records_probe.py의 scenario가 이 상태들을 등록한다.
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import LANGS, scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import modal, open_settings, save  # noqa: E402
from card2294_app_records_screens import assert_screen, by, enter, open_user, records, save_button  # noqa: E402

BOX = '(el) => { const r = el.getBoundingClientRect(); return {x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom, radius: parseFloat(getComputedStyle(el).borderTopLeftRadius)}; }'
LINE_JS = '(el) => { const s = getComputedStyle(el); return el.getBoundingClientRect().height <= parseFloat(s.lineHeight) * 1.5 && el.scrollWidth <= el.clientWidth + 1; }'
STYLE_JS = '(el) => { const s = getComputedStyle(el); return {border: s.borderTopColor, width: s.borderTopWidth, style: s.borderTopStyle, bg: s.backgroundColor}; }'
VIEW_HEIGHT = 1000


def box(locator):
    return locator.evaluate(BOX)


def stats_buttons(page, ctx):
    open_settings(page, ctx, 'shared&usageStats=fixture')
    by(page, 'settings-category-usage-stats').click()
    expect(by(page, 'usage-stats-date-row')).to_be_visible()
    page.wait_for_timeout(800)
    buttons = by(page, 'usage-stats-date-row').get_by_role('button')
    assert buttons.count() == 2, '세션 통계 날짜 줄 단추 수'
    return box(buttons.first), box(buttons.last)


def assert_day_buttons(page, lang):
    previous, nxt = box(by(page, 'usage-log-previous')), box(by(page, 'usage-log-next'))
    for name, item in (('이전', previous), ('다음', nxt)):
        assert abs(item['w'] - item['h']) <= 1, f'{lang} {name} 날짜 단추가 원이 아니다 {item}'
        assert item['radius'] >= item['w'] / 2 - 1, f'{lang} {name} 날짜 단추 모서리 {item}'
    date = by(page, 'usage-log-date')
    assert date.evaluate(LINE_JS), f'{lang} 날짜 글이 한 줄이 아니다'
    middle = box(date)
    assert previous['r'] <= middle['x'] + 1 and middle['r'] <= nxt['x'] + 1, f'{lang} 날짜 글이 단추 사이를 벗어난다'
    text = date.evaluate('(el) => { const range = document.createRange(); range.selectNodeContents(el); const r = range.getBoundingClientRect(); return (r.left + r.right) / 2; }')
    assert abs(text - (previous['r'] + nxt['x']) / 2) <= 2, f'{lang} 날짜 글이 두 단추 사이 가운데가 아니다'
    return previous, nxt


def log_head(page, ctx):
    enter(page, ctx, 'usage-log')
    expect(by(page, 'usage-log-rows')).to_be_visible()
    previous, nxt = assert_day_buttons(page, 'ko')
    device, refresh = box(by(page, 'usage-log-device').get_by_role('button')), box(by(page, 'usage-log-refresh'))
    assert abs(device['h'] - refresh['h']) <= 0.5, f'기기 칸 {device["h"]}과 새로고침 {refresh["h"]} 높이가 다르다'
    assert abs((device['y'] + device['h'] / 2) - (refresh['y'] + refresh['h'] / 2)) <= 1, '기기 칸과 새로고침의 세로 가운데가 다르다'
    assert refresh['radius'] >= refresh['h'] / 2 - 1, f'새로고침 모서리가 알약이 아니다 {refresh["radius"]}/{refresh["h"]}'
    assert abs(refresh['r'] - nxt['r']) <= 0.5, f'새로고침 오른쪽 끝선 {refresh["r"]}이 다음 날 단추 {nxt["r"]}과 다르다'
    more_style, refresh_style = (by(page, name).evaluate(STYLE_JS) for name in ('usage-log-more', 'usage-log-refresh'))
    assert more_style == refresh_style, f'새로고침의 테두리와 바탕이 더 보기와 다르다 {refresh_style} {more_style}'
    shot(page, ctx, 'log-head')
    stats_previous, stats_next = stats_buttons(page, ctx)
    for mine, other in ((previous, stats_previous), (nxt, stats_next)):
        assert abs(mine['w'] - other['w']) <= 0.5 and abs(mine['h'] - other['h']) <= 0.5, f'세션 통계 날짜 단추와 크기가 다르다 {mine} {other}'
    save(ctx, {'previous': previous, 'next': nxt, 'device': device, 'refresh': refresh, 'stats': [stats_previous, stats_next]})
    enter(page, ctx, 'usage-log')
    return modal(page)


def log_head_languages(page, ctx):
    measured = {}
    for lang in LANGS:
        enter(page, ctx, 'usage-log', None, lang)
        expect(by(page, 'usage-log-rows')).to_be_visible()
        assert_day_buttons(page, lang)
        assert by(page, 'usage-log-refresh').locator('div[dir]').first.evaluate(LINE_JS), f'{lang} 새로고침 글이 한 줄이 아니다'
        measured[lang] = box(by(page, 'usage-log-date'))
        shot(page, ctx, f'log-head-{lang}')
    save(ctx, measured)
    return modal(page)


def log_actions(page, ctx):
    enter(page, ctx, 'usage-log', 'log-more-error')
    rows = box(by(page, 'usage-log-rows'))
    scroll_to(page, by(page, 'usage-log-more'))
    more = box(by(page, 'usage-log-more'))
    assert more['w'] <= 240 and abs(more['x'] - rows['x']) <= 1, f'더 보기가 글 폭이 아니거나 행 시작선과 다르다 {more} {rows}'
    by(page, 'usage-log-more').click()
    alert = page.get_by_role('alert').last
    expect(alert).to_be_visible()
    failed, again = box(alert), box(by(page, 'usage-log-more'))
    assert 0 <= again['y'] - failed['b'] <= 17, f'더 보기 실패 문구가 단추 바로 위가 아니다 {failed} {again}'
    assert again['w'] <= 240, f'실패 뒤 더 보기 폭 {again["w"]}'
    save(ctx, {'more': more, 'failed': failed, 'more_after': again, 'rows': rows})
    return modal(page)


def user_delete_width(page, ctx):
    open_user(page, ctx, state='users-save-error')
    scroll_to(page, by(page, 'user-delete'))
    delete, email = box(by(page, 'user-delete')), box(by(page, 'user-email'))
    assert delete['w'] <= 240 and abs(delete['x'] - email['x']) <= 1, f'사용자 삭제가 글 폭이 아니거나 칸 시작선과 다르다 {delete} {email}'
    save(ctx, {'delete': delete, 'email': email})
    return modal(page)


def user_many_folders(page, ctx):
    page.set_viewport_size({'width': ctx['width'], 'height': VIEW_HEIGHT})
    enter(page, ctx, 'users', 'users-many-folders')
    by(page, 'user-add').click()
    expect(by(page, 'user-email')).to_be_editable()
    expect(page.locator('[data-testid^="user-folder-sample-folder-"]')).to_have_count(300)
    scroll_to(page, by(page, 'user-folder-sample-folder-300'))
    save_button(page).click()
    message = by(page, 'user-email-error')
    expect(message).to_have_text(records('emailRequired'))
    page.wait_for_timeout(500)
    email, shown = box(by(page, 'user-email')), box(message)
    assert 0 <= shown['y'] - (email['y'] + email['h']) <= 12, f'이메일 문구가 이메일 칸 바로 아래가 아니다 {email} {shown}'
    for name, item in (('이메일 칸', email), ('문구', shown)):
        assert item['y'] >= 0 and item['b'] <= VIEW_HEIGHT, f'저장 뒤 {name}이 화면 밖이다 {item}'
    shot(page, ctx, 'many-folders-after-save')
    by(page, 'user-email').fill('s')
    expect(message).to_have_count(0)
    save(ctx, {'email': email, 'message': shown, 'viewport': page.viewport_size})
    return modal(page)
