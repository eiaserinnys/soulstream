from pathlib import Path

from playwright.sync_api import expect

ROOT = Path(__file__).resolve().parents[3]
WIDTHS = [390, 1210]
TITLE_ALLOW = ({'rule': 'contrast', 'selector': '[data-testid="card-detail-title"]',
                'why': '기존 카드 제목과 상태 칩이 다른 색을 쓰지만 한 텍스트 범위로 측정된다.'},)
MODAL_ALLOW = tuple({'rule': rule, 'selector': '#root *',
                     'why': '열린 모달의 반투명 배경 뒤에 있는 기존 카드 화면이다.'}
                    for rule in ('overlap', 'contrast')) + (
    {'rule': 'overlap', 'selector': '[aria-label="미리보기 배경 닫기"]',
     'why': '모달을 닫는 전체 화면 배경은 모달 내용 아래에 깔린다.'},
)


def open_question(page, ctx):
    page.goto(f"{ctx['base_url']}/assets/ios-components/index.html?section=cardQuestion&scene=ra&theme=dark&safeArea=fixture", wait_until='load')
    block = page.get_by_test_id('card-question-q-request')
    expect(block).to_be_visible()
    block.scroll_into_view_if_needed()
    page.evaluate('async () => { await document.fonts.ready; }')
    return block


def basic(page, ctx):
    block = open_question(page, ctx)
    expect(block.get_by_label('질문 이미지')).to_be_visible()
    expect(block.get_by_label('질문 파일')).to_be_visible()


def attachment(page, ctx, label, name):
    block = open_question(page, ctx)
    block.get_by_label(label).click()
    page.wait_for_timeout(500)
    page.screenshot(path=str(ctx['out'] / f"{name}-{ctx['width']}-dark-click.png"))
    expect(page.get_by_test_id('attachment-preview-modal')).to_be_attached()
    expect(page.get_by_role('dialog')).to_be_visible()
    expect(page.get_by_label('원본 저장')).to_be_visible()


def scenario(probe):
    probe.serve(ROOT / 'unified-dashboard/dist')
    probe.context_options(locale='ko-KR', timezone_id='Asia/Seoul', reduced_motion='reduce')

    def setup(context, ctx):
        context.add_cookies([{'name': 'review', 'value': 'fixture', 'url': ctx['base_url']}])
        context.route('**/api/auth/status', lambda route: route.fulfill(json={'authenticated': True}))
        context.route('**/api/attachments/review-file/content**', lambda route: route.fulfill(status=204))

    probe.before_page(setup)
    probe.state('question', basic, widths=WIDTHS, themes=['dark'], allow=TITLE_ALLOW)
    probe.state('image-modal', lambda page, ctx: attachment(page, ctx, '질문 이미지', 'image'), widths=WIDTHS, themes=['dark'], allow=MODAL_ALLOW)
    probe.state('file-modal', lambda page, ctx: attachment(page, ctx, '질문 파일', 'file'), widths=WIDTHS, themes=['dark'], allow=MODAL_ALLOW)
