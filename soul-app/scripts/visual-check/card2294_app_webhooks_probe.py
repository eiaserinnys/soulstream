"""카드 #2294 앱 B2b: 설정 「웹훅」 화면 검사(목록, 만들기, 1회 값, 상세, 스위치, 전달 기록, 폐기와 삭제).

검수 창 설정 견본(`section=nativeSettings`)을 export한 뒤 screen-probe로 돌린다.
    node soul-app/scripts/export-components.mjs
    python3 "$AGENT_COMMON_FILES_DIR/skills/screen-probe/screen_probe.py" run \
        soul-app/scripts/visual-check/card2294_app_webhooks_probe.py --out <캡처 폴더>

상태(`?state=hooks-*` 견본으로 장면을 고른다)
- toc, toc-description: 목차 위치와 아이콘, 네 언어 설명 한 줄
- list, list-empty, list-no-active, list-long, sessions-error: 두 구역 목록과 꺼진 행 글 대비, 빈 상태, 긴 이름과 주소, 세션 목록 실패
- loading, loading-shift, inbound-error, outbound-error: 읽는 동안의 틀과 첫 제목 위치, 구역별 읽기 실패와 다시 시도
- row-lines: 네 언어 나열 줄이 낱말 가운데서 끊기지 않음
- inbound-form, inbound-align, inbound-404/422/fail, inbound-result, result-copy, result-leave: 들어오는 웹훅 만들기와 1회 값
- outbound-form, outbound-align, outbound-403/404/challenge/422/fail, outbound-slow, outbound-result: 나가는 웹훅 등록
- inbound-detail(-past), requests-*, revoke(-404/-error): 최근 요청과 폐기
- outbound-detail, outbound-off, deliveries-*, toggle-*, resend-*, delete(-404/-error): 스위치, 전달 기록, 다시 보내기, 삭제
- op14-focus, op15-tab-escape, op16-narrow-overflow, op17-list-error, op18-resize
"""
from __future__ import annotations

import sys
from pathlib import Path

from playwright.sync_api import expect  # noqa: F401

sys.path.insert(0, str(Path(__file__).resolve().parent))
import card2294_app_webhooks_create as create  # noqa: E402
import card2294_app_webhooks_detail as detail  # noqa: E402
import card2294_app_webhooks_lists as lists  # noqa: E402
import card2294_app_webhooks_review as review  # noqa: E402
from card2294_app_agents_helpers import png  # noqa: E402
from card2294_app_git_helpers import WIDTHS  # noqa: E402
from card2294_app_nav_probe import ALLOW as NAV_ALLOW, ROOT, THEMES  # noqa: E402
from card2294_app_webhooks_helpers import hook  # noqa: E402

ALLOW = (*NAV_ALLOW, {
    'rule': 'contrast',
    'selector': '[data-testid^="outbound-event-"] > div:first-child > div',
    'why': '체크 표시 아이콘 글리프(그래픽 기준 3:1). accent 바탕과 accentText 표시는 기존 체크 행과 같은 모양이다',
}, {
    'rule': 'contrast',
    'selector': '[data-testid^="inbound-row-"] > div:nth-child(2), [data-testid^="outbound-row-"] > div:nth-child(2)',
    'why': '측정 오차: 행 끝 「›」 표시의 글자색은 textSecondary(#53575d)로 행 바탕(#fafafc)에서 7:1이다. 가는 글리프라 캡처 픽셀로는 가장 연한 가장자리 픽셀이 잡힌다',
})


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')
    probe.before_page(lambda context, ctx: (
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True})),
        context.route('**/api/agents/*/portrait*', lambda route: route.fulfill(body=png(), content_type='image/png')),
    ))
    for name, run in (('toc', lists.toc), ('list', lists.list_default), ('inbound-form', create.inbound_form), ('outbound-form', create.outbound_form),
                      ('inbound-detail', detail.inbound_detail), ('outbound-detail', detail.outbound_detail)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    for name, run in (
        ('list-empty', lists.list_empty), ('list-no-active', lists.list_no_active), ('list-long', lists.list_long),
        ('sessions-error', lists.sessions_error), ('loading', lists.loading),
        ('inbound-error', lists.section_error('inbound', 'outbound')), ('outbound-error', lists.section_error('outbound', 'inbound')),
        ('outbound-align', create.outbound_alignment),
        ('inbound-404', create.inbound_error('inbound-create-404', 'inbound-target-error', hook('common.sessionUnavailable'))),
        ('inbound-422', create.inbound_error('inbound-create-422', 'inbound-create-result', hook('common.checkInput'))),
        ('inbound-fail', create.inbound_error('inbound-create-error', 'inbound-create-result', hook('inbound.createError'))),
        ('outbound-403', create.outbound_error('outbound-create-403', 'outbound-target-error', hook('common.sessionUnavailable'), 'outbound-target')),
        ('outbound-404', create.outbound_error('outbound-create-404', 'outbound-target-error', hook('common.sessionUnavailable'), 'outbound-target')),
        ('outbound-challenge', create.outbound_error('outbound-create-challenge', 'outbound-url-error', hook('outbound.challenge.timeout'), 'outbound-url')),
        ('outbound-422', create.outbound_error('outbound-create-422', 'outbound-create-result', hook('common.checkInput'))),
        ('outbound-fail', create.outbound_error('outbound-create-error', 'outbound-create-result', hook('outbound.createError'))),
        ('outbound-slow', create.outbound_slow), ('result-copy', create.copy_result), ('result-leave', create.leave_result),
        ('inbound-detail-past', detail.inbound_detail_past),
        ('inbound-replay', detail.inbound_replay),
        ('requests-error', detail.requests_state('requests-error', 'inbound-requests-error', hook('inbound.requestsError'))),
        ('requests-loading', detail.requests_state('requests-loading', 'inbound-requests-loading')),
        ('requests-empty', detail.requests_state('requests-empty', 'inbound-detail', hook('inbound.noRequests'))),
        ('revoke', detail.revoke), ('revoke-404', detail.revoke_404), ('revoke-error', detail.revoke_error),
        ('outbound-off', detail.outbound_off),
        ('deliveries-error', detail.deliveries_state('deliveries-error', 'outbound-deliveries-error')),
        ('deliveries-empty', detail.deliveries_state('deliveries-empty', 'outbound-detail')),
        ('deliveries-slow', detail.deliveries_state('deliveries-slow-dead', 'outbound-deliveries-loading')),
        ('toggle-error', detail.toggle_error), ('toggle-404', detail.toggle_404),
        ('resend', detail.resend),
        ('resend-409', detail.resend_notice('resend-409', 'outbound.redeliveryDisabled')),
        ('resend-error', detail.resend_notice('resend-error', 'outbound.redeliveryError')),
        ('resend-dead', detail.resend_notice('resend-dead', 'outbound.redeliveryFailed')),
        ('resend-skipped', detail.resend_notice('resend-skipped', 'outbound.redeliveryError')),
        ('delete', detail.delete), ('delete-404', detail.delete_404), ('delete-error', detail.delete_error),
        ('op14-focus', review.focus_steps), ('op17-list-error', review.list_error),
    ):
        probe.state(name, run, widths=[390, 1210], themes=THEMES, allow=ALLOW)
    for name, run in (('inbound-result', create.inbound_result), ('outbound-result', create.outbound_result)):
        probe.state(name, run, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('inbound-align', create.inbound_alignment, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('row-lines', lists.row_lines, widths=WIDTHS, themes=THEMES, allow=ALLOW)
    probe.state('toggle-immediate', detail.toggle_immediate, widths=[390, 1210], themes=['light'], allow=ALLOW)
    probe.state('toc-description', lists.toc_description, widths=[360, 390], themes=['light'], allow=ALLOW)
    probe.state('loading-shift', lists.loading_shift, widths=WIDTHS, themes=['light'], allow=ALLOW)
    probe.state('op15-tab-escape', review.tab_and_escape, widths=[1210], themes=THEMES, allow=ALLOW)
    probe.state('op16-narrow-overflow', review.narrow_overflow, widths=[360], themes=THEMES, allow=ALLOW)
    probe.state('op18-resize', review.resize, widths=[1210], themes=THEMES, allow=ALLOW)
