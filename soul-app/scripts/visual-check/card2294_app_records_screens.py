"""카드 #2294 앱 B6 프로브의 공용 도우미와 사용 로그, 사용자, 파일 저장소 화면 상태."""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import scroll_to, shot  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, modal, no_overflow, open_settings, save, text_of,
)

NEW_ITEMS = ('usage-log', 'users', 'file-storage')
TAB_KEYS = {'usage-log': 'usage_log', 'users': 'users', 'file-storage': 'file_storage'}
ROOTS = {'usage-log': 'usage-log-screen', 'users': 'users-panel', 'file-storage': 'file-storage-screen'}
BOARD_FIELDS = ('endpoint', 'bucket', 'accessKeyId', 'secretAccessKey')
SCREEN_JS = """(root) => { const box = root.getBoundingClientRect();
  const shown = [...root.querySelectorAll('div[dir]')].filter(el => el.getClientRects().length);
  const inputs = [...root.querySelectorAll('input')].filter(el => el.getClientRects().length);
  return {
    empty: shown.filter(el => !el.textContent.trim()).length,
    clipped: shown.filter(el => {
      const r = el.getBoundingClientRect(); const ellipsis = getComputedStyle(el).textOverflow === 'ellipsis';
      return r.left < box.left - 1 || r.right > box.right + 1 || (!ellipsis && el.scrollWidth > el.clientWidth + 1)
        || (r.width < 24 && r.height > parseFloat(getComputedStyle(el).lineHeight) * 1.5);
    }).map(el => el.textContent),
    outside: inputs.filter(el => { const r = el.getBoundingClientRect(); return r.left < box.left - 1 || r.right > box.right + 1; })
      .map(el => el.getAttribute('aria-label')),
    mono: shown.filter(el => getComputedStyle(el).fontFamily.includes('monospace')).map(el => el.textContent),
  }; }"""
FIELD_JS = """(el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el);
  return { left: r.left, right: r.right, height: r.height, text: r.left + parseFloat(s.paddingLeft), radius: s.borderTopLeftRadius,
    family: s.fontFamily, size: s.fontSize, type: el.type, filled: el.value !== '' }; }"""


def admin(lang, key, **values):
    value = text_of(lang, 'admin', key)
    for name, replacement in values.items():
        value = value.replace('{{%s}}' % name, str(replacement))
    return value


def records(key):
    return text_of('ko', 'app-settings', f'recordsSettings.{key}')


def by(page, test_id):
    return page.get_by_test_id(test_id)


def enter(page, ctx, category, state=None, lang='ko'):
    open_settings(page, ctx, state, lang)
    by(page, f'settings-category-{category}').click()
    expect(by(page, ROOTS[category])).to_be_visible()
    expect(by(page, 'settings-modal-header')).to_contain_text(text_of(lang, 'settings', f'tabs.{TAB_KEYS[category]}.label'))
    page.wait_for_timeout(600)


def assert_screen(page, ctx, category, width=None):
    """가로 넘침, 잘린 글, 빈 글 줄이 없고 고정폭은 식별자에만 쓴다."""
    no_overflow(page, width or ctx['width'])
    got = by(page, ROOTS[category]).evaluate(SCREEN_JS)
    assert not got['empty'], f"빈 글 줄이 {got['empty']}개 있다"
    assert not got['clipped'], f"글이 잘리거나 넘친다 {got['clipped']}"
    assert not got['outside'], f"입력 칸이 밖으로 나간다 {got['outside']}"
    prose = [text for text in got['mono'] if not text.startswith(('session:', 'card:', 'folder:'))]
    assert not prose, f'식별자 밖 고정폭 글 {prose}'


def active_id(page):
    page.wait_for_timeout(300)
    return page.evaluate(ACTIVE_JS)


def log_rows(page):
    return page.locator('[data-testid="usage-log-rows"] > [data-testid^="usage-log-row-"]')


def log_day(page, ctx):
    enter(page, ctx, 'usage-log')
    expect(log_rows(page)).to_have_count(5)
    first = by(page, 'usage-log-row-first-session')
    expect(first).to_contain_text('09:00:07')
    expect(first).to_contain_text(admin('ko', 'log.view_open'))
    expect(first).to_contain_text('session:sample-s')
    expect(by(page, 'usage-log-row-first-raw')).to_contain_text('sample_custom_event')
    expect(by(page, 'usage-log-row-first-search')).to_contain_text('query_length=12 results=3')
    for name, tag in (('session', 'BUTTON'), ('folder', 'BUTTON'), ('card', 'DIV'), ('raw', 'DIV')):
        assert by(page, f'usage-log-row-first-{name}').evaluate('el => el.tagName') == tag, f'{name} 행의 누름 가능 여부'
    expect(by(page, 'usage-log-next')).to_have_attribute('aria-disabled', 'true')
    expect(by(page, 'usage-log-retention')).to_have_text(admin('ko', 'log.retention'))
    expect(by(page, 'settings-scope-save')).to_have_count(0)
    assert_screen(page, ctx, 'usage-log')
    shot(page, ctx, 'today')
    today = by(page, 'usage-log-date').inner_text()
    by(page, 'usage-log-previous').click()
    expect(by(page, 'usage-log-date')).not_to_have_text(today)
    expect(log_rows(page)).to_have_count(5)
    expect(by(page, 'usage-log-next')).not_to_have_attribute('aria-disabled', 'true')
    by(page, 'usage-log-next').click()
    expect(by(page, 'usage-log-date')).to_have_text(today)
    return modal(page)


def log_more(page, ctx):
    enter(page, ctx, 'usage-log')
    scroll_to(page, by(page, 'usage-log-more'))
    by(page, 'usage-log-more').click()
    expect(log_rows(page)).to_have_count(6)
    expect(by(page, 'usage-log-more')).to_have_count(0)
    assert_screen(page, ctx, 'usage-log')
    scroll_to(page, by(page, 'usage-log-retention'))
    return modal(page)


def log_more_error(page, ctx):
    enter(page, ctx, 'usage-log', 'log-more-error')
    scroll_to(page, by(page, 'usage-log-more'))
    by(page, 'usage-log-more').click()
    expect(page.get_by_role('alert').filter(has_text=admin('ko', 'log.requestError', status=503))).to_be_visible()
    expect(log_rows(page)).to_have_count(5)
    shot(page, ctx, 'failed')
    by(page, 'usage-log-more').click()
    expect(log_rows(page)).to_have_count(6)
    return modal(page)


def log_empty(page, ctx):
    enter(page, ctx, 'usage-log', 'log-empty')
    expect(page.get_by_text(admin('ko', 'log.empty'), exact=True)).to_be_visible()
    expect(by(page, 'usage-log-more')).to_have_count(0)
    assert_screen(page, ctx, 'usage-log')
    return modal(page)


def log_device(page, ctx):
    enter(page, ctx, 'usage-log')
    trigger = by(page, 'usage-log-device').get_by_role('button')
    trigger.click()
    option = page.get_by_role('button', name=f"{admin('ko', 'log.soul-app')} · sample-i (5)")
    expect(option).to_be_visible()
    shot(page, ctx, 'sheet')
    option.click()
    expect(by(page, 'usage-log-device')).to_contain_text(f"{admin('ko', 'log.soul-app')} · sample-i (5)")
    expect(log_rows(page)).to_have_count(5)
    assert_screen(page, ctx, 'usage-log')
    return modal(page)


def log_open_session(page, ctx):
    enter(page, ctx, 'usage-log')
    by(page, 'usage-log-row-first-card').click()
    page.wait_for_timeout(300)
    expect(modal(page)).to_be_visible()
    by(page, 'usage-log-row-first-session').click()
    expect(modal(page)).to_have_count(0)


def log_long(page, ctx):
    enter(page, ctx, 'usage-log', 'log-long')
    assert_screen(page, ctx, 'usage-log')
    return modal(page)


def user_row(page, email):
    return by(page, f'user-row-{email}')


def users_list(page, ctx):
    enter(page, ctx, 'users')
    row = user_row(page, 'sample.member@example.com')
    expect(row).to_contain_text('공개 예시 설계, 공개 예시 구현, ' + admin('ko', 'users.deletedFolder'))
    expect(user_row(page, 'sample.admin@example.com')).to_contain_text(records('admin'))
    expect(user_row(page, 'sample.admin@example.com')).to_contain_text(admin('ko', 'users.all'))
    expect(user_row(page, 'sample.guest@example.com')).to_contain_text(admin('ko', 'users.all'))
    assert_screen(page, ctx, 'users')
    return modal(page)


def open_user(page, ctx, email='sample.member@example.com', state=None):
    enter(page, ctx, 'users', state)
    user_row(page, email).click()
    expect(by(page, 'user-editor')).to_be_visible()
    page.wait_for_timeout(300)


def save_button(page):
    return by(page, 'settings-scope-save')


def users_create(page, ctx):
    enter(page, ctx, 'users')
    by(page, 'user-add').click()
    expect(by(page, 'user-email')).to_be_editable()
    expect(by(page, 'user-folder-access')).to_have_text(admin('ko', 'users.allAccess'))
    expect(by(page, 'user-delete')).to_have_count(0)
    save_button(page).click()
    expect(by(page, 'user-email-error')).to_have_text(records('emailRequired'))
    expect(by(page, 'user-editor-result')).to_have_count(0)
    assert_screen(page, ctx, 'users')
    shot(page, ctx, 'empty-email')
    by(page, 'user-email').fill('sample.new@example.com')
    expect(by(page, 'user-email-error')).to_have_count(0)
    by(page, 'user-folder-sample-folder-docs').click()
    expect(by(page, 'user-folder-sample-folder-docs')).to_have_attribute('aria-checked', 'true')
    expect(by(page, 'user-folder-access')).to_have_text(admin('ko', 'users.selectedAccess'))
    assert_screen(page, ctx, 'users')
    shot(page, ctx, 'filled')
    save_button(page).click()
    expect(user_row(page, 'sample.new@example.com')).to_contain_text('공개 예시 문서')
    return modal(page)


def users_edit(page, ctx):
    open_user(page, ctx)
    expect(by(page, 'user-email')).not_to_be_editable()
    email, name = by(page, 'user-email').evaluate(FIELD_JS), by(page, 'user-name').evaluate(FIELD_JS)
    for key in ('left', 'right', 'height', 'text', 'radius', 'family', 'size'):
        assert email[key] == name[key], f'이메일 칸과 이름 칸의 {key}가 다르다 {email} {name}'
    expect(by(page, 'user-folder-access')).to_have_text(admin('ko', 'users.selectedAccess'))
    assert_screen(page, ctx, 'users')
    shot(page, ctx, 'member')
    by(page, 'user-admin').click()
    expect(by(page, 'user-folder-access')).to_have_text(admin('ko', 'users.adminAccess'))
    row = by(page, 'user-folder-sample-folder-design')
    expect(row).to_have_attribute('aria-disabled', 'true')
    expect(row).to_have_css('opacity', '0.45')
    row.click(force=True)
    expect(row).to_have_attribute('aria-checked', 'true')
    scroll_to(page, by(page, 'user-folders'))
    assert_screen(page, ctx, 'users')
    return modal(page)


def users_save_error(page, ctx):
    open_user(page, ctx, state='users-save-error')
    before = by(page, 'user-delete').bounding_box()['y']
    by(page, 'user-name').fill('바꾼 이름')
    save_button(page).click()
    result = by(page, 'user-editor-result')
    expect(result).to_have_text('At least one admin user is required')
    page.wait_for_timeout(500)
    expect(by(page, 'user-name')).to_have_value('바꾼 이름')
    scroll_to(page, result)
    folders, message, button = (item.bounding_box() for item in (by(page, 'user-folders'), result, by(page, 'user-delete')))
    inside = message['y'] - (folders['y'] + folders['height'])
    between = button['y'] - (message['y'] + message['height'])
    save(ctx, {'form_to_result': inside, 'result_to_delete': between, 'delete_before': before, 'delete_after': button['y']})
    assert 0 <= inside <= 17, f'저장 결과가 양식 바로 아래가 아니다 {inside}'
    assert between >= inside * 2, f'저장 결과와 삭제 단추가 묶음 사이만큼 떨어지지 않았다 {inside} {between}'
    assert_screen(page, ctx, 'users')
    return modal(page)


def users_delete(page, ctx):
    open_user(page, ctx, state='users-confirm')
    scroll_to(page, by(page, 'user-delete'))
    by(page, 'user-delete').click()
    harness = by(page, 'entry-shell-os-alert-harness')
    expect(harness).to_contain_text(admin('ko', 'users.confirmRemove', email='sample.member@example.com'))
    page.wait_for_timeout(700)
    shot(page, ctx, 'confirm')
    by(page, 'entry-shell-os-menu-1').click()
    expect(by(page, 'user-editor')).to_have_count(0)
    expect(user_row(page, 'sample.member@example.com')).to_have_count(0)
    expect(user_row(page, 'sample.admin@example.com')).to_be_visible()
    return modal(page)


def users_delete_error(page, ctx):
    open_user(page, ctx, state='users-delete-error')
    scroll_to(page, by(page, 'user-delete'))
    by(page, 'user-delete').click()
    by(page, 'entry-shell-os-menu-1').click()
    expect(by(page, 'user-delete-result')).to_have_text('At least one admin user is required')
    expect(by(page, 'user-editor')).to_be_visible()
    page.wait_for_timeout(500)
    scroll_to(page, by(page, 'user-delete-result'))
    assert_screen(page, ctx, 'users')
    return modal(page)


def users_empty(page, ctx):
    enter(page, ctx, 'users', 'users-empty')
    expect(page.get_by_text(admin('ko', 'users.empty'), exact=True)).to_be_visible()
    expect(by(page, 'user-add')).to_be_visible()
    assert_screen(page, ctx, 'users')
    return modal(page)


def users_long(page, ctx):
    enter(page, ctx, 'users', 'users-long')
    assert_screen(page, ctx, 'users')
    shot(page, ctx, 'list')
    page.locator('[data-testid^="user-row-public-"]').click()
    expect(by(page, 'user-editor')).to_be_visible()
    page.wait_for_timeout(300)
    assert_screen(page, ctx, 'users')
    return modal(page)


def field(page, purpose, name):
    return by(page, f'storage-{purpose}-{name}')


def storage(page, ctx):
    enter(page, ctx, 'file-storage')
    expect(field(page, 'board', 'bucket')).to_have_value('sample-board')
    expect(by(page, 'storage-board-key-status')).to_have_text(admin('ko', 'storage.keyStatus', status=admin('ko', 'storage.keySaved')))
    expect(by(page, 'storage-attachment-key-status')).to_have_text(admin('ko', 'storage.keyStatus', status=admin('ko', 'storage.keyUnset')))
    expect(by(page, 'storage-board-delete-secret')).to_have_count(1)
    expect(by(page, 'storage-attachment-delete-secret')).to_have_count(0)
    boxes = [field(page, purpose, name).evaluate(FIELD_JS) for purpose in ('board', 'attachment') for name in BOARD_FIELDS]
    for key in ('left', 'right', 'height', 'text', 'radius'):
        assert len({box[key] for box in boxes}) == 1, f'칸의 {key}가 서로 다르다 {boxes}'
    for box in boxes:
        expected = '13px' if box['filled'] and box['type'] == 'text' else '15px'
        assert box['size'] == expected, f'칸 글꼴 크기가 입력 상태와 다르다 {expected} {box}'
    expect(save_button(page)).to_be_disabled()
    padding = field(page, 'board', 'secretAccessKey').evaluate('el => parseFloat(getComputedStyle(el).paddingRight)')
    reveal = by(page, 'storage-board-secretAccessKey-reveal').bounding_box()
    assert padding >= reveal['width'], f'보기 단추가 입력 글을 가린다 {padding} {reveal}'
    assert_screen(page, ctx, 'file-storage')
    shot(page, ctx, 'board')
    scroll_to(page, by(page, 'storage-attachment-check'))
    return modal(page)


def storage_secret(page, ctx):
    enter(page, ctx, 'file-storage')
    secret = field(page, 'board', 'secretAccessKey')
    reveal = by(page, 'storage-board-secretAccessKey-reveal')
    expect(secret).to_have_value('')
    expect(secret).to_have_attribute('type', 'password')
    expect(reveal).to_have_attribute('aria-label', admin('ko', 'config.show'))
    secret.fill('sample-secret')
    reveal.click()
    expect(secret).to_have_attribute('type', 'text')
    expect(reveal).to_have_attribute('aria-label', admin('ko', 'config.hide'))
    shot(page, ctx, 'shown')
    reveal.click()
    expect(secret).to_have_attribute('type', 'password')
    by(page, 'storage-board-delete-secret').click()
    expect(secret).not_to_be_editable()
    assert_screen(page, ctx, 'file-storage')
    return modal(page)


def save_storage(page, ctx, state, text):
    enter(page, ctx, 'file-storage', state)
    field(page, 'board', 'bucket').fill('sample-next')
    expect(save_button(page)).to_be_enabled()
    save_button(page).click()
    result = by(page, 'storage-board-result')
    expect(result).to_have_text(text)
    page.wait_for_timeout(500)
    expect(result).to_be_in_viewport()
    assert_screen(page, ctx, 'file-storage')
    return modal(page)


def storage_saved(page, ctx):
    root = save_storage(page, ctx, None, admin('ko', 'storage.saved'))
    expect(field(page, 'board', 'bucket')).to_have_value('sample-next')
    expect(save_button(page)).to_be_disabled()
    return root


def storage_conflict(page, ctx):
    root = save_storage(page, ctx, 'storage-conflict', admin('ko', 'storage.conflict'))
    expect(field(page, 'board', 'bucket')).to_have_value('sample-board')
    return root


def storage_invalid(page, ctx):
    root = save_storage(page, ctx, 'storage-invalid', admin('ko', 'storage.invalidSettings'))
    expect(field(page, 'board', 'bucket')).to_have_value('sample-next')
    return root


def check(page, purpose, text):
    button = by(page, f'storage-{purpose}-check')
    scroll_to(page, button)
    button.click()
    result = by(page, f'storage-{purpose}-result')
    expect(result).to_have_text(text)
    page.wait_for_timeout(300)
    scroll_to(page, result)


def storage_check(page, ctx):
    enter(page, ctx, 'file-storage')
    check(page, 'board', admin('ko', 'storage.checkOk'))
    shot(page, ctx, 'ok')
    check(page, 'attachment', admin('ko', 'storage.checkNotConfigured'))
    shot(page, ctx, 'not-configured')
    enter(page, ctx, 'file-storage', 'storage-check-failed')
    check(page, 'board', admin('ko', 'storage.checkAccessFailed'))
    assert_screen(page, ctx, 'file-storage')
    return modal(page)


def storage_long(page, ctx):
    enter(page, ctx, 'file-storage', 'storage-long')
    assert_screen(page, ctx, 'file-storage')
    return modal(page)
