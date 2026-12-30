from playwright.sync_api import expect


def register(state, fake_type, open_global, open_folder, open_runs, ready, layout, choose, allow):
    def folder(page, ctx):
        dialog, ws = open_folder(page, ctx, fake_type())
        ready(ws)
        combo = ws.get_by_role("combobox", name="분류 에이전트")
        choose(page, combo, "분류 담당")
        ws.locator('[data-rule-id="rule-preset"] [data-settings-list-row]').click()
        ws.get_by_test_id("automation-back").click()
        expect(combo).to_contain_text("분류 담당")
        ws.evaluate("el => el.scrollTop = 0")
        layout(page, ws)
        return dialog

    def header(rule):
        def show(page, ctx):
            dialog, ws = open_global(page, ctx, fake_type())
            ready(ws)
            ws.locator(f'[data-rule-id="{rule}"] [data-settings-list-row]').click()
            expect(ws.locator(".automation-rule-detail header")).to_be_visible()
            if rule == "rule-tripped":
                run = ws.locator(".automation-health-run-id")
                expect(run).to_be_visible()
                assert run.evaluate("el => el.getBoundingClientRect().right <= el.parentElement.getBoundingClientRect().right + 1 && el.title && el.textContent.includes(el.title) && getComputedStyle(el).textOverflow === 'ellipsis'")
            layout(page, ws)
            return dialog
        return show

    def more(failed):
        def show(page, ctx):
            fake = fake_type()
            dialog, ws = open_runs(page, ctx, fake)
            rows = ws.get_by_test_id("automation-run-row")
            expect(rows).to_have_count(2)
            loader = ws.get_by_test_id("automation-runs-autoloader")
            detail = ws.get_by_test_id("automation-detail")
            fake.hold_runs = True
            detail.evaluate("el => el.scrollTop = el.scrollHeight")
            expect(loader.get_by_role("status")).to_be_visible()
            fake.hold_runs = False
            combo = ws.get_by_role("combobox", name="실행 상태 필터")
            choose(page, combo, "억제됨")
            expect(rows).to_have_count(1)
            fake.release_runs()
            choose(page, combo, "전체 상태")
            expect(rows).to_have_count(2)
            detail.evaluate("el => el.scrollTop = el.scrollHeight")
            expect(rows).to_have_count(3)
            choose(page, combo, "억제됨")
            expect(rows).to_have_count(1)
            fake.hold_more = not failed
            fake.fail_more = failed
            choose(page, combo, "전체 상태")
            expect(rows).to_have_count(2)
            detail.evaluate("el => el.scrollTop = el.scrollHeight")
            expect(loader.get_by_role("button" if failed else "status")).to_be_visible()
            if failed:
                expect(loader.get_by_role("status")).to_have_text("실행 이력을 더 불러오지 못했습니다.")
            detail.evaluate("el => el.scrollTop = el.scrollHeight")
            return dialog
        return show

    state("folder-list", folder, [390, 640, 1440])
    state("global-short", header("rule-preset"), [390])
    state("global-health", header("rule-tripped"), [390])
    state("global-more-loading", more(False), [1440, 390])
    state("global-more-error", more(True), [1440, 390], allow=allow)

    def binding_result(conflict):
        def show(page, ctx):
            dialog, ws = open_folder(page, ctx, fake_type(conflict_bindings=conflict))
            ready(ws)
            card = ws.get_by_test_id("automation-bindings")
            combo = card.get_by_role("combobox", name="분류 에이전트")
            choose(page, combo, "분류 담당")
            save = card.get_by_role("button", name="바인딩 저장")
            save.evaluate("el => el.scrollIntoView({block: 'end', behavior: 'instant'})")
            save.click()
            notice = card.get_by_role("alert" if conflict else "status")
            expect(notice).to_contain_text("다른 곳에서 먼저 바뀌었습니다" if conflict else "바인딩을 저장했습니다.")
            expect(combo).to_contain_text("분류 담당")
            bounds = notice.evaluate("""el => {
                const view = el.closest('.automation-workspace').getBoundingClientRect()
                const box = el.getBoundingClientRect()
                return [box.top - view.top, view.bottom - box.bottom, box.left - view.left, view.right - box.right]
            }""")
            assert min(bounds) >= 0, bounds
            layout(page, ws)
            return dialog
        return show

    state("folder-binding-conflict", binding_result(True), [390, 640, 1440], allow=allow)
    state("folder-binding-success", binding_result(False), [390, 640, 1440])
