"""카드 #2294 앱 B4 단위: 설정 「Git과 저장소」 화면 검사.
검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_git_probe.py --out <캡처 폴더>

노드 고르기는 iOS ActionSheet라 웹에 없다. 검수 창이 실제 선택지를 `window.__reviewActionSheet`에 넘긴다.

상태
- toc / toc-non-admin: 노드와 연결 묶음 순서, 관리자 전용 항목
- git, git-back, git-saved, git-field-error: 기본 화면, 뒤로, 저장 줄, 칸 오류
- git-nodes-none, git-unsupported, git-key-*, git-check-*: 노드 안내, 키 만들기와 접속 확인
- git-root-unset, git-root-missing, git-empty, git-long: 저장소 루트와 목록
- git-cloning, git-cloned, git-clone-failed, git-poll-error: 클론 진행과 결과
- op14-focus, op15-tab-escape, op16-narrow-overflow, op18-resize: ui-design 0절 14~18번
  (17번은 git-nodes-error, git-load-error, git-clone-busy)
- 도우미는 card2294_app_git_helpers.py, 화면 검수에서 더한 상태는 card2294_app_git_review.py
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect

sys.path.insert(0, str(Path(__file__).resolve().parent))
from card2294_app_git_helpers import (  # noqa: E402
    LANGS, SECTION, WIDTHS, assert_inside, assert_node_row, assert_repo_rows, clone, enter, field, label, pick_node,
    save_button, scroll_to, shot, show_end,
)
from card2294_app_git_review import add_review_states, assert_blocked, assert_toc_icons, clone_starts  # noqa: E402
from card2294_app_nav_probe import (  # noqa: E402
    ACTIVE_JS, ALLOW, BACK_INDEX, ROOT, THEMES, WIDE_FROM, assert_toc, modal, open_settings, save, text_of,
)


def toc(page, ctx):
    open_settings(page, ctx)
    expect(page.get_by_test_id('settings-category-git-repos')).to_be_visible()
    scroll_to(page, page.get_by_test_id('settings-category-git-repos'))
    save(ctx, assert_toc(page, ctx, admin=True))
    assert_toc_icons(page)
    return modal(page)


def toc_non_admin(page, ctx):
    open_settings(page, ctx, 'non-admin')
    save(ctx, assert_toc(page, ctx, admin=False))
    assert_toc_icons(page)
    expect(page.get_by_test_id('settings-category-git-repos')).to_have_count(0)
    return modal(page)


def git(page, ctx):
    enter(page, ctx)
    expect(page.get_by_test_id('git-node-row')).to_contain_text('public-node')
    expect(field(page, 'name')).to_have_value('Public Example')
    expect(field(page, 'email')).to_have_value('public@example.test')
    expect(page.get_by_test_id('git-public-key')).to_contain_text('ssh-ed25519')
    expect(field(page, 'host')).to_have_value('github.com')
    expect(save_button(page)).to_be_disabled()
    assert_node_row(page)
    assert_repo_rows(page, 3)
    assert_inside(page, ctx)
    shot(page, ctx, 'top')
    page.get_by_test_id('git-copy-key').click()
    expect(page.get_by_test_id('git-copy-key')).to_have_text(label('ko', 'common.copied'))
    expect(page.get_by_test_id('git-copy-key')).to_have_text(label('ko', 'common.copy'), timeout=4000)
    scroll_to(page, page.get_by_test_id('git-clone'))
    shot(page, ctx, 'repos')
    options = pick_node(page, 'public-node-1')
    assert 'public-node-2' not in options and text_of('ko', 'app-sessions', 'selection.auto') not in options, options
    expect(field(page, 'name')).to_be_visible()
    save(ctx, {'sheet': options})
    show_end(page)




def git_back(page, ctx):
    enter(page, ctx)
    if ctx['width'] < WIDE_FROM:
        page.get_by_label(BACK_INDEX).click()
        assert_toc(page, ctx, admin=True)
    else:
        expect(page.get_by_test_id('settings-sidebar-scroll')).to_be_visible()
    return modal(page)


def git_saved(page, ctx):
    enter(page, ctx)
    field(page, 'name').fill('Public Next')
    expect(save_button(page)).to_be_enabled()
    save_button(page).click()
    expect(page.get_by_text(label('ko', 'git.saved'))).to_be_visible()
    expect(save_button(page)).to_be_disabled()
    expect(field(page, 'name')).to_have_value('Public Next')
    assert_inside(page, ctx)
    return modal(page)


def git_field_error(page, ctx):
    enter(page, ctx, 'git-field-error')
    field(page, 'email').fill('broken')
    save_button(page).click()
    error = page.get_by_test_id('git-field-email').get_by_role('alert')
    expect(error).to_have_text(label('ko', 'git.invalidEmail'))
    expect(field(page, 'email')).to_have_value('broken')
    assert error.bounding_box()['y'] >= field(page, 'email').bounding_box()['y'] + 40, '메일 칸 아래가 아니다'
    assert_inside(page, ctx)
    return modal(page)


def notice_only(state, key, node_row):
    def run(page, ctx):
        enter(page, ctx, state)
        expect(page.get_by_test_id(SECTION)).to_contain_text(label('ko', key))
        expect(page.get_by_test_id('git-node-row')).to_have_count(1 if node_row else 0)
        expect(field(page, 'name')).to_have_count(0)
        expect(save_button(page)).to_have_count(0)
        assert_inside(page, ctx)
        return modal(page)
    return run


def git_key_missing(page, ctx):
    enter(page, ctx, 'git-key-missing')
    create = page.get_by_test_id('git-create-key')
    expect(create).to_be_visible()
    expect(page.get_by_test_id('git-public-key')).to_have_count(0)
    assert_inside(page, ctx)
    shot(page, ctx, 'before')
    create.click()
    expect(page.get_by_test_id('git-public-key')).to_contain_text('ssh-ed25519')
    expect(page.get_by_test_id('git-copy-key')).to_be_visible()
    assert_inside(page, ctx)
    shot(page, ctx, 'created')
    show_end(page)


def git_key_public_missing(page, ctx):
    enter(page, ctx, 'git-key-public-missing')
    expect(page.get_by_test_id(SECTION)).to_contain_text(label('ko', 'git.noPublicKey'))
    expect(page.get_by_test_id('git-copy-key')).to_have_count(0)
    assert_inside(page, ctx)
    return modal(page)


def git_check_ok(page, ctx):
    enter(page, ctx)
    page.get_by_test_id('git-check').click()
    connected = page.get_by_text(label('ko', 'git.connected'), exact=True)
    expect(connected).to_be_visible()
    button = page.get_by_test_id('git-check').bounding_box()
    mark = connected.bounding_box()
    assert abs((button['y'] + button['height'] / 2) - (mark['y'] + mark['height'] / 2)) <= 3, '연결됨이 단추와 같은 줄이 아니다'
    toggle = page.get_by_test_id('git-output-toggle')
    expect(toggle).to_have_attribute('aria-expanded', 'false')
    expect(page.get_by_text('successfully authenticated')).to_have_count(0)
    scroll_to(page, toggle)
    shot(page, ctx, 'folded')
    toggle.click()
    expect(toggle).to_have_attribute('aria-expanded', 'true')
    expect(page.get_by_text('successfully authenticated')).to_be_visible()
    scroll_to(page, toggle)
    assert_inside(page, ctx)
    return modal(page)


def git_check_fail(page, ctx):
    enter(page, ctx, 'git-check-fail')
    page.get_by_test_id('git-check').click()
    error = page.get_by_role('alert').filter(has_text=label('ko', 'git.sshAuthFailed'))
    expect(error).to_be_visible()
    expect(page.get_by_text(label('ko', 'git.connected'), exact=True)).to_have_count(0)
    scroll_to(page, error)
    assert_inside(page, ctx)
    return modal(page)


def repos_state(state, key, **values):
    def run(page, ctx):
        enter(page, ctx, state)
        text = page.get_by_text(label('ko', key, **values))
        expect(text).to_be_visible()
        expect(page.locator('[data-testid^="git-repo-"]')).to_have_count(0)
        expect(page.get_by_test_id('git-clone')).to_have_count(1 if state == 'git-empty' else 0)
        scroll_to(page, text)
        assert_inside(page, ctx)
        return modal(page)
    return run


def git_long(page, ctx):
    enter(page, ctx, 'git-long')
    key = page.get_by_test_id('git-public-key')
    expect(key).to_be_visible()
    section = page.get_by_test_id(SECTION).bounding_box()
    box = key.bounding_box()
    assert box['x'] + box['width'] <= section['x'] + section['width'] + 1 and box['height'] > 40, f'긴 공개 키가 줄바꿈되지 않는다 {box}'
    assert_repo_rows(page, 4)
    assert_inside(page, ctx)
    scroll_to(page, key)
    shot(page, ctx, 'key')
    scroll_to(page, page.locator('[data-testid^="git-repo-"]').first)
    shot(page, ctx, 'repos')
    clone(page, 'https://example.test/' + 'public-long-segment-without-break-' * 6 + '.git')
    assert_inside(page, ctx)
    return modal(page)


def git_cloning(page, ctx):
    enter(page, ctx, 'git-cloning')
    progress = page.get_by_test_id('git-cloning')
    expect(progress).to_contain_text(label('ko', 'git.cloning'))
    assert_blocked(page, True)
    page.get_by_test_id('git-clone').click(force=True)
    assert clone_starts(page) == 0, '진행 중에 가져오기를 또 보냈다'
    scroll_to(page, progress)
    assert_inside(page, ctx)
    return modal(page)


def git_cloned(page, ctx):
    enter(page, ctx)
    clone(page)
    expect(page.get_by_test_id('git-cloning')).to_be_visible()
    done = page.get_by_text(label('ko', 'git.cloned', name='next'))
    expect(done).to_be_visible(timeout=6000)
    expect(field(page, 'remoteUrl')).to_have_value('')
    scroll_to(page, done)
    assert_inside(page, ctx)
    return modal(page)


def git_clone_failed(page, ctx):
    enter(page, ctx, 'git-clone-failed')
    clone(page)
    error = page.get_by_role('alert').filter(has_text=label('ko', 'git.privateHint'))
    expect(error).to_be_visible(timeout=6000)
    expect(error).to_contain_text(label('ko', 'git.authFailed'))
    assert_blocked(page, False)
    scroll_to(page, error)
    assert_inside(page, ctx)
    return modal(page)


def git_clone_busy(page, ctx):
    enter(page, ctx, 'git-clone-busy')
    clone(page)
    error = page.get_by_role('alert').filter(has_text=label('ko', 'git.cloneBusy'))
    expect(error).to_be_visible()
    expect(field(page, 'remoteUrl')).to_have_value('https://example.test/public/next.git')
    scroll_to(page, error)
    assert_inside(page, ctx)
    return modal(page)


def git_poll_error(page, ctx):
    enter(page, ctx, 'git-poll-error')
    clone(page)
    retry = page.get_by_test_id('git-poll-retry')
    expect(retry).to_be_visible(timeout=6000)
    expect(page.get_by_role('alert').filter(has_text=label('ko', 'git.pollError'))).to_be_visible()
    scroll_to(page, retry)
    assert_inside(page, ctx)
    return modal(page)




def retry_state(state, retry_id, namespace, key):
    def run(page, ctx):
        enter(page, ctx, state)
        retry = page.get_by_test_id(retry_id)
        expect(retry).to_be_visible()
        expect(page.get_by_test_id(SECTION)).to_contain_text(text_of('ko', namespace, key))
        retry.click()
        expect(retry).to_be_visible()
        expect(save_button(page)).to_have_count(0)
        assert_inside(page, ctx)
        return modal(page)
    return run




def tab_and_escape(page, ctx):
    enter(page, ctx)
    page.get_by_test_id('git-node-row').focus()
    visited = [page.evaluate(ACTIVE_JS)]
    for _ in range(8):
        page.keyboard.press('Tab')
        visited.append(page.evaluate(ACTIVE_JS))
    for info in visited:
        assert info and info['visible'] and info['inModal'], info
    expected = ['git-node-row', label('ko', 'git.name'), label('ko', 'git.email'), 'git-copy-key', label('ko', 'git.host'),
                'git-check', label('ko', 'git.remoteUrl'), label('ko', 'git.folderName'), 'git-clone']
    assert [info['id'] for info in visited] == expected, f"Tab 순서 {[info['id'] for info in visited]}"
    page.get_by_test_id('git-check').focus()
    page.keyboard.press('Enter')
    expect(page.get_by_test_id('git-output-toggle')).to_be_visible()
    save(ctx, {'tab': visited})
    page.keyboard.press('Escape')
    expect(modal(page)).to_have_count(0)


def narrow_overflow(page, ctx):
    for lang in LANGS:
        open_settings(page, ctx, lang=lang)
        assert_toc(page, ctx, admin=True, lang=lang)
        enter(page, ctx, lang=lang)
        assert_inside(page, ctx)
        assert_repo_rows(page, 3)
        shot(page, ctx, f'{lang}-top')
        page.get_by_test_id('git-check').click()
        expect(page.get_by_test_id('git-output-toggle')).to_be_visible()
        scroll_to(page, page.get_by_test_id('git-output-toggle'))
        shot(page, ctx, f'{lang}-ssh')
        scroll_to(page, page.get_by_test_id('git-clone'))
        shot(page, ctx, f'{lang}-repos')
        enter(page, ctx, 'git-long', lang)
        assert_inside(page, ctx)
        assert_repo_rows(page, 4)
        shot(page, ctx, f'{lang}-long')
        enter(page, ctx, 'git-unsupported', lang)
        assert_inside(page, ctx)
        shot(page, ctx, f'{lang}-unsupported')


def resize(page, ctx):
    enter(page, ctx)
    field(page, 'name').fill('창 크기를 바꿔도 남는 이름')
    field(page, 'remoteUrl').fill('git@example.test:public/kept.git')
    for width in (1210, 390, 834, 360, 1210):
        page.set_viewport_size({'width': width, 'height': 1000})
        page.wait_for_timeout(700)
        wide = width >= WIDE_FROM
        expect(page.get_by_test_id('settings-wide-layout' if wide else 'settings-compact-layout')).to_be_visible()
        expect(field(page, 'name')).to_have_value('창 크기를 바꿔도 남는 이름')
        expect(field(page, 'remoteUrl')).to_have_value('git@example.test:public/kept.git')
        assert_inside(page, ctx, width)
    return modal(page)


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce',
                          permissions=['clipboard-read', 'clipboard-write'])
    probe.before_page(lambda context, ctx: context.route(
        '**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})))
    for name, run in (
        ('toc', toc), ('toc-non-admin', toc_non_admin), ('git', git), ('git-back', git_back),
        ('git-field-error', git_field_error),
        ('git-nodes-none', notice_only('git-nodes-none', 'git.offline', False)),
        ('git-unsupported', notice_only('git-unsupported', 'git.updateNode', True)),
        ('git-key-missing', git_key_missing), ('git-check-ok', git_check_ok), ('git-check-fail', git_check_fail),
        ('git-root-missing', repos_state('git-root-missing', 'git.noRoot', path='/srv/public-example/projects')),
        ('git-empty', repos_state('git-empty', 'git.noRepos')), ('git-long', git_long),
        ('git-cloning', git_cloning), ('git-clone-failed', git_clone_failed),
    ):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('git-saved', git_saved), ('git-key-public-missing', git_key_public_missing),
        ('git-root-unset', repos_state('git-root-unset', 'git.noRootConfig')),
        ('git-cloned', git_cloned), ('git-clone-busy', git_clone_busy), ('git-poll-error', git_poll_error),
        ('git-load-error', retry_state('git-load-error', 'git-reload', 'accounts', 'git.loadError')),
        ('git-nodes-error', retry_state('nodes-error', 'git-nodes-retry', 'app-settings', 'settingsContent.couldntLoadNodesTryAgain')),
        ('op15-tab-escape', tab_and_escape),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', narrow_overflow, widths=[360, 834], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', resize, widths=[1210], themes=THEMES, allow=ALLOW)
    add_review_states(probe)
