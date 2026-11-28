const delayedNodeRequest = '**/__review/folder-nodes';
const savedNode = 'public-node';

async function checkDelayedFolderNodes(context, base, prefix, theme, scene, { openSample, shot, check }) {
  for (const { section, testID, screenshot } of [
    { section: 'dialogues', testID: 'folder-defaults-node', screenshot: 'folder-settings-node-pending' },
    { section: 'project', testID: 'folder-context-defaults', screenshot: 'folder-context-node-pending' },
  ]) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => check(scene + ' 노드 견본 오류', false, error.message));
    await page.addInitScript((id) => {
      const selector = '[data-testid="' + id + '"]';
      const values = [];
      const record = (value) => { if (value != null && values.at(-1) !== value) values.push(value); };
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (mutation.type === 'characterData' && mutation.target.parentElement?.closest(selector)
              && mutation.oldValue?.includes('알 수 없는 노드')) record(mutation.oldValue);
        }
        record(document.querySelector(selector)?.textContent);
      });
      observer.observe(document, { subtree: true, childList: true, characterData: true, characterDataOldValue: true });
      window.folderNodeValues = values;
    }, testID);
    let release;
    const pending = new Promise((resolve) => { release = resolve; });
    await page.route(delayedNodeRequest, async (route) => {
      await pending;
      await route.fulfill({ status: 204 });
    });
    try {
      const requested = page.waitForRequest(delayedNodeRequest);
      const query = new URLSearchParams({ section, theme, slowFolderNodes: '1' });
      if (section === 'dialogues') query.set('folderSheet', 'settings');
      await page.goto(base + prefix + 'index.html?' + query);
      if (section === 'dialogues') {
        await openSample(page, 'folder-settings');
        await page.getByTestId('settings-segment-folder-defaults-own').click();
      }
      await requested;
      const row = page.getByTestId(testID);
      await row.scrollIntoViewIfNeeded();
      const waitingText = await row.textContent();
      await shot(page, screenshot);
      const responded = page.waitForResponse(delayedNodeRequest);
      release();
      await responded;
      await row.getByText(section === 'dialogues' ? savedNode : /공개 예시 에이전트 · public-node/).waitFor();
      const finalText = await row.textContent();
      const changes = await page.evaluate(() => window.folderNodeValues);
      check(scene + ' ' + screenshot + ' 응답 전후 저장 노드 ID 표시',
        waitingText.includes(savedNode) && finalText.includes(savedNode)
        && changes.some((value) => value.includes(savedNode))
        && changes.every((value) => !value.includes('알 수 없는 노드')), { waitingText, finalText, changes });
    } finally {
      release();
      await page.close();
    }
  }
}

module.exports = { checkDelayedFolderNodes };
