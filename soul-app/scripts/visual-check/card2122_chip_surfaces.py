from parity_harness import FRAMES, capture_area


def capture(run, go_folder):
    def today(page, frame, width):
        row = page.get_by_test_id('card-row-public-running-layout')
        row.scroll_into_view_if_needed()
        row.wait_for(state='visible')

    def folder(page, frame, width):
        go_folder(page, frame, width)
        row = page.locator('[data-testid^="card-row-"][data-testid$="-layout"]').first
        row.scroll_into_view_if_needed()
        row.wait_for(state='visible')

    def dependencies(page, frame, width):
        page.get_by_test_id('card-dependencies').wait_for(state='visible')

    def live(page, frame, width):
        page.get_by_test_id('chat-ui-live-ready').first.wait_for(state='visible')

    def report(page, frame, width):
        column = page.get_by_test_id('review-persistent-column-default')
        column.scroll_into_view_if_needed()
        row = column.get_by_text('#1220 PAS 채팅창의 질문 줄: 답이나 철회 뒤 표시 바꾸기', exact=True)
        row.scroll_into_view_if_needed()
        row.wait_for(state='visible')

    capture_area(run, 'chip-today', FRAMES, today, section='section=rows&safeArea=fixture')
    capture_area(run, 'chip-folder', FRAMES, folder)
    capture_area(run, 'chip-dependencies', FRAMES, dependencies,
                 query='&view=detail&scene=wait2', section='section=cardDependencies&safeArea=fixture')
    capture_area(run, 'chip-chat-live', FRAMES, live,
                 query='&sample=live&doc=cardList', section='section=chatUiRenderer&safeArea=fixture')
    capture_area(run, 'chip-report-timeline', FRAMES, report,
                 section='section=chat&safeArea=fixture')
