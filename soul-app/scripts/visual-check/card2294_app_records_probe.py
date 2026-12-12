"""카드 #2294 앱 B6: 설정 「기록과 관리」의 사용 로그, 사용자, 파일 저장소 화면 검사.

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_records_probe.py --out <캡처 폴더>

상태
- toc / toc-non-admin / toc-description: 목차 순서와 아이콘, 관리자 전용, 네 언어 설명 한 줄
- log, log-more, log-empty, log-device, log-open-session, log-long, log-more-error
- users-list, users-create, users-edit, users-save-error, users-delete, users-delete-error, users-empty, users-long
- storage, storage-secret, storage-saved, storage-conflict, storage-invalid, storage-check, storage-long
- log-head, log-head-languages, log-actions, user-delete-width, user-many-folders: 반려 4건 배치 단언(날짜 원형 단추, 기기 줄 높이, 글 폭 단추, 폴더 300개 이메일 문구)
- nest-mix: 사용자와 에이전트 중첩 목적지를 오가도 추가 단추와 뒤로 가기가 섞이지 않음
- loading, loading-shift: 읽는 동안의 틀과 첫 제목 위치
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-*-error, op18-resize
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import LANGS, WIDTHS, scroll_to, shot  # noqa: E402
from card2294_app_git_review import DESCRIPTION_JS, assert_toc_icons  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, open_settings, save, text_of,
)
from card2294_app_records_layout import (  # noqa: E402
    log_actions, log_head, log_head_languages, user_delete_width, user_many_folders,
)
from card2294_app_agents_helpers import png  # noqa: E402
from card2294_app_records_nest import nest_mix  # noqa: E402
from card2294_app_records_screens import (  # noqa: E402
    NEW_ITEMS, admin, by, enter, assert_screen, active_id, log_day, log_more,
    log_more_error, log_empty, log_device, log_open_session, log_long, user_row, users_list, open_user,
    users_create, users_edit, users_save_error, users_delete, users_delete_error, users_empty, users_long, field,
    storage, storage_secret, storage_saved, storage_conflict, storage_invalid, storage_check, storage_long,
)

RECORDS_ALLOW = (*ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid^="user-folder-sample-"] > div:first-child > div',
    'why': '체크 표시 아이콘 글리프(그래픽 기준 3:1, 실측 3.91:1). accent 바탕과 accentText 표시는 기존 카드 항목 체크 칸과 같은 모양이다',
}, {
    'rule': 'contrast',
    'selector': '[data-testid="usage-log-previous"] > div, [data-testid="usage-log-next"] > div',
    'why': '날짜 이동 단추 글리프. 세션 통계 날짜 줄(usage-stats-date-row)과 같은 부품과 accent 글리프(3.50:1)이고, 오늘에서 막힌 다음 날 단추는 비활성 흐림(0.55)이다',
}, {
    'rule': 'overlap',
    'selector': 'input[data-testid$="-secretAccessKey"]',
    'why': '칸 안 보기 단추. 입력 글은 단추 폭만큼 오른쪽 여백을 두어 가리지 않는다(storage 상태가 여백을 단언한다)',
})


def toc(page, ctx):
    open_settings(page, ctx)
    scroll_to(page, by(page, 'settings-category-file-storage'))
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    assert_toc_icons(page)
    for item in ('users', 'file-storage'):
        expect(by(page, f'settings-category-{item}')).to_have_count(0)
    scroll_to(page, by(page, 'settings-category-usage-log'))
    return modal(page)


def toc_description(page, ctx):
    measured = {}
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        neighbor = by(page, 'settings-category-usage-stats').evaluate(DESCRIPTION_JS)
        for item in NEW_ITEMS:
            row = by(page, f'settings-category-{item}')
            scroll_to(page, row)
            got = row.evaluate(DESCRIPTION_JS)
            measured[f'{lang}-{item}'] = got
            assert got['lines'] == 1 and got['height'] <= got['line'] * 1.5, f'{lang} {item} 설명이 한 줄이 아니다 {got}'
            assert abs(got['row'] - neighbor['row']) <= 1, f'{lang} {item} 행 높이가 이웃과 다르다 {got} {neighbor}'
        shot(page, ctx, lang)
    save(ctx, measured)
    return modal(page)


def loading(page, ctx):
    enter(page, ctx, 'usage-log', 'log-loading')
    expect(by(page, 'usage-log-date')).to_be_visible()
    expect(by(page, 'usage-log-device')).to_be_visible()
    expect(by(page, 'usage-log-loading')).to_be_visible()
    assert_screen(page, ctx, 'usage-log')
    shot(page, ctx, 'log')
    enter(page, ctx, 'users', 'users-loading')
    expect(by(page, 'users-loading')).to_be_visible()
    expect(by(page, 'user-add')).to_be_visible()
    assert_screen(page, ctx, 'users')
    shot(page, ctx, 'users')
    enter(page, ctx, 'file-storage', 'storage-loading')
    for purpose, key in (('board', 'storage.board'), ('attachment', 'storage.attachments')):
        expect(page.get_by_text(admin('ko', key), exact=True)).to_be_visible()
        expect(by(page, f'storage-{purpose}-loading')).to_be_visible()
    assert_screen(page, ctx, 'file-storage')
    return modal(page)


def loading_shift(page, ctx):
    measured = {}
    scenes = (
        ('usage-log', 'log-slow', lambda: by(page, 'usage-log-date'), 'usage-log-loading'),
        ('users', 'users-slow', lambda: page.get_by_text(admin('ko', 'users.description'), exact=True), 'users-loading'),
        ('file-storage', 'storage-slow', lambda: page.get_by_text(admin('ko', 'storage.board'), exact=True), 'storage-board-loading'),
    )
    for category, state, title, marker in scenes:
        enter(page, ctx, category, state)
        expect(by(page, marker)).to_be_visible()
        before = title().bounding_box()['y']
        expect(by(page, marker)).to_have_count(0, timeout=8000)
        page.wait_for_timeout(300)
        after = title().bounding_box()['y']
        measured[category] = {'loading': before, 'loaded': after}
        assert abs(before - after) <= 1, f'{category} 첫 제목이 움직인다 {measured}'
    save(ctx, measured)
    return modal(page)


def retry_after_error(category, state, retry, done, text):
    def run(page, ctx):
        enter(page, ctx, category, state)
        error = page.get_by_role('alert').filter(has_text=text)
        expect(error).to_be_visible()
        if category == 'users':
            expect(by(page, 'user-add')).to_have_count(0)
        assert_screen(page, ctx, category)
        shot(page, ctx, 'failed')
        by(page, retry).click()
        expect(by(page, done).first).to_be_visible()
        expect(error).to_have_count(0)
        return modal(page)
    return run


def focus_after_press(page, ctx):
    steps = {}
    enter(page, ctx, 'usage-log')
    by(page, 'usage-log-previous').click()
    steps['이전 날'] = active_id(page)
    by(page, 'usage-log-next').click()
    steps['다음 날(오늘 도착)'] = active_id(page)
    by(page, 'usage-log-refresh').click()
    steps['새로 고침'] = active_id(page)
    trigger = by(page, 'usage-log-device').get_by_role('button')
    trigger.click()
    steps['기기 시트 열기'] = active_id(page)
    page.keyboard.press('Escape')
    steps['기기 시트 Esc'] = active_id(page)
    expect(modal(page)).to_be_visible()
    open_user(page, ctx, state='users-confirm')
    by(page, 'user-folder-sample-folder-docs').click()
    steps['폴더 체크'] = active_id(page)
    page.keyboard.press(' ')
    steps['폴더 체크 Space'] = active_id(page)
    expect(by(page, 'user-folder-sample-folder-docs')).to_have_attribute('aria-checked', 'false')
    scroll_to(page, by(page, 'user-delete'))
    by(page, 'user-delete').click()
    steps['삭제 확인 열기'] = active_id(page)
    by(page, 'entry-shell-os-menu-0').click()
    steps['삭제 취소'] = active_id(page)
    enter(page, ctx, 'file-storage')
    by(page, 'storage-board-secretAccessKey-reveal').click()
    steps['비밀 키 보기'] = active_id(page)
    by(page, 'storage-board-check').click()
    steps['연결 확인'] = active_id(page)
    save(ctx, steps)
    kept = {'이전 날': 'usage-log-previous', '다음 날(오늘 도착)': 'usage-log-next', '새로 고침': 'usage-log-refresh',
            '폴더 체크': 'user-folder-sample-folder-docs', '폴더 체크 Space': 'user-folder-sample-folder-docs',
            '비밀 키 보기': 'storage-board-secretAccessKey-reveal', '연결 확인': 'storage-board-check'}
    for name, test_id in kept.items():
        assert steps[name] and steps[name]['id'] == test_id and steps[name]['visible'], f'{name} 뒤 초점 {steps[name]}'


def tab_and_escape(page, ctx):
    visited = {}
    enter(page, ctx, 'usage-log')
    by(page, 'usage-log-previous').focus()
    order = [active_id(page)['id']]
    for _ in range(3):
        page.keyboard.press('Tab')
        order.append(active_id(page)['id'])
    visited['usage-log'] = order
    assert order[0] == 'usage-log-previous' and order[-1] == 'usage-log-refresh', f'사용 로그 Tab 순서 {order}'
    open_user(page, ctx)
    by(page, 'user-name').focus()
    order = [active_id(page)['id']]
    for _ in range(3):
        page.keyboard.press('Tab')
        order.append(active_id(page)['id'])
    visited['users'] = order
    switch = text_of('ko', 'app-settings', 'recordsSettings.admin')
    assert order == ['user-name', switch, 'user-folder-sample-folder-design', 'user-folder-sample-folder-build'], f'사용자 Tab 순서 {order}'
    enter(page, ctx, 'file-storage')
    field(page, 'board', 'accessKeyId').focus()
    order = [active_id(page)['id']]
    for _ in range(2):
        page.keyboard.press('Tab')
        order.append(active_id(page)['id'])
    visited['file-storage'] = order
    assert order == [f'storage-board-accessKeyId', 'storage-board-secretAccessKey', 'storage-board-secretAccessKey-reveal'], f'저장소 Tab 순서 {order}'
    save(ctx, visited)
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        for state in (None, 'log-long'):
            enter(page, ctx, 'usage-log', state, lang)
            assert_screen(page, ctx, 'usage-log')
            shot(page, ctx, f"{lang}-{state or 'default'}-log")
        for state in (None, 'users-long'):
            enter(page, ctx, 'users', state, lang)
            assert_screen(page, ctx, 'users')
            page.locator('[data-testid^="user-row-"]').nth(1).click()
            page.wait_for_timeout(300)
            assert_screen(page, ctx, 'users')
            shot(page, ctx, f"{lang}-{state or 'default'}-user")
        for state in (None, 'storage-long'):
            enter(page, ctx, 'file-storage', state, lang)
            assert_screen(page, ctx, 'file-storage')
            shot(page, ctx, f"{lang}-{state or 'default'}-storage")


def resize(page, ctx):
    open_user(page, ctx)
    by(page, 'user-name').fill('창 크기를 바꿔도 남는 이름')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(by(page, 'settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(by(page, 'user-name')).to_have_value('창 크기를 바꿔도 남는 이름')
        assert_screen(page, ctx, 'users', width)
    return modal(page)


def back(page, ctx):
    open_user(page, ctx)
    page.get_by_label(text_of('ko', 'app-settings', 'settingsScreen.backToUsers')).click()
    expect(by(page, 'user-editor')).to_have_count(0)
    expect(user_row(page, 'sample.member@example.com')).to_be_visible()
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (
        ('toc', toc), ('toc-non-admin', toc_non_admin), ('log', log_day), ('users-list', users_list),
        ('users-edit', users_edit), ('users-save-error', users_save_error), ('storage', storage),
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=RECORDS_ALLOW)
    for name, run in (
        ('log-more', log_more), ('log-empty', log_empty), ('log-device', log_device), ('log-long', log_long),
        ('users-create', users_create), ('users-delete', users_delete), ('users-delete-error', users_delete_error),
        ('users-empty', users_empty), ('users-long', users_long), ('storage-secret', storage_secret),
        ('storage-saved', storage_saved), ('storage-conflict', storage_conflict), ('storage-invalid', storage_invalid),
        ('storage-check', storage_check), ('storage-long', storage_long), ('loading', loading),
        ('log-more-error', log_more_error), ('log-open-session', log_open_session), ('back', back),
        ('op14-focus', focus_after_press), ('op15-tab-escape', tab_and_escape),
        ('op17-log-error', retry_after_error('usage-log', 'log-error', 'usage-log-retry', 'usage-log-rows', admin('ko', 'log.requestError', status=503))),
        ('op17-users-error', retry_after_error('users', 'users-error', 'users-retry', 'user-add', admin('ko', 'users.loadError'))),
        ('op17-storage-error', retry_after_error('file-storage', 'storage-error', 'storage-board-retry', 'storage-board-bucket', admin('ko', 'storage.loadError'))),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=RECORDS_ALLOW)
    for name, run, widths in (
        ('log-head', log_head, WIDTHS), ('log-actions', log_actions, WIDTHS), ('user-delete-width', user_delete_width, WIDTHS),
        ('user-many-folders', user_many_folders, [390, 1210]), ('log-head-languages', log_head_languages, [360]),
    ):
        probe.state(name, run, widths=widths, themes=['light'], allow=RECORDS_ALLOW)
    probe.state('nest-mix', nest_mix, widths=[390, 1210], themes=['light'], allow=RECORDS_ALLOW)
    probe.state('toc-description', toc_description, widths=[360, 390], themes=['light'], allow=RECORDS_ALLOW)
    probe.state('loading-shift', loading_shift, widths=WIDTHS, themes=['light'], allow=RECORDS_ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360], themes=THEMES, allow=RECORDS_ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=RECORDS_ALLOW)
