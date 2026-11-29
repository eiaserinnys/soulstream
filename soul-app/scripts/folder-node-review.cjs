const delayedNodeRequest = '**/__review/folder-nodes';
const savedNode = 'public-node';
const executionLabel = '공개 예시 에이전트 · public-node · 사용 가능한 예시 모델';
const summaryRows = ['folder-context-guidance', 'folder-context-references', 'folder-context-defaults'];
const inheritedDefaults = 'folder-settings-inherited-defaults';
const inheritedLoading = inheritedDefaults + '-loading';
const inheritedLabel = '공개 예시 프로젝트' + executionLabel;

async function recordRows(page, ids) {
  await page.addInitScript((rowIds) => {
    const values = Object.fromEntries(rowIds.map((id) => [id, []]));
    const observer = new MutationObserver(() => {
      for (const id of rowIds) {
        const value = document.querySelector('[data-testid="' + id + '"]')?.textContent;
        if (value != null && values[id].at(-1) !== value) values[id].push(value);
      }
    });
    observer.observe(document, { subtree: true, childList: true, characterData: true });
    window.folderNodeValues = values;
  }, ids);
}

async function holdNodeRequests(page) {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  await page.route(delayedNodeRequest, async (route) => {
    await pending;
    await route.fulfill({ status: 204 });
  });
  return release;
}

async function openInheritedDefaults(page, base, prefix, theme, sample, params, openSample) {
  const query = new URLSearchParams({ section: 'dialogues', theme, ...params });
  if (sample === 'folder-settings') query.set('folderSheet', 'settings');
  await page.goto(base + prefix + 'index.html?' + query);
  await openSample(page, sample);
  for (const id of ['folder-guidance', 'folder-defaults']) {
    const inherit = page.getByTestId('settings-segment-' + id + '-inherit');
    if (await inherit.getAttribute('aria-pressed') !== 'true') await inherit.click();
  }
  await page.getByTestId('settings-segment-folder-defaults-inherit').scrollIntoViewIfNeeded();
}

async function checkInheritedFolderNodes(context, base, prefix, theme, scene, { openSample, shot, check }) {
  for (const sample of ['folder-create', 'folder-settings']) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    await recordRows(page, [inheritedDefaults]);
    const release = await holdNodeRequests(page);
    try {
      const requested = page.waitForRequest(delayedNodeRequest);
      await openInheritedDefaults(page, base, prefix, theme, sample, { slowFolderNodes: '1' }, openSample);
      await requested;
      const row = page.getByTestId(inheritedDefaults);
      const loading = await page.getByTestId(inheritedLoading).isVisible();
      const waiting = await row.count() ? await row.textContent() : null;
      const guidance = await page.getByTestId('folder-settings-inherited-guidance').textContent();
      const reference = await page.getByTestId('folder-reference-inherited-public-atom-soulstream').textContent();
      await shot(page, sample + '-inherit-waiting');
      const responded = page.waitForResponse(delayedNodeRequest);
      release();
      await responded;
      const finalValue = row.getByText(executionLabel, { exact: true });
      await finalValue.waitFor();
      const oneLine = await finalValue.evaluate((element) => {
        const { whiteSpace, textOverflow } = getComputedStyle(element);
        return whiteSpace === 'nowrap' && textOverflow === 'ellipsis';
      });
      const changes = (await page.evaluate((id) => window.folderNodeValues[id], inheritedDefaults))
        .map((value) => value.replace(/\p{Co}/gu, ''));
      await shot(page, sample + '-inherit-final');
      check(scene + ' ' + sample + ' 물려받기 실행 환경은 조회가 끝난 뒤 표시된다',
        loading && waiting === null && /결정은 실제 근거/.test(guidance) && reference.includes('soulstream')
        && changes.length === 1 && changes[0] === inheritedLabel && oneLine,
        { loading, waiting, guidance, reference, changes, oneLine });
    } finally {
      release();
      await page.close();
    }
  }
}

async function checkDelayedFolderNodes(context, base, prefix, theme, scene, { openSample, shot, check }) {
  for (const { section, testID, screenshot } of [
    { section: 'dialogues', testID: 'folder-defaults-node', screenshot: 'folder-settings-node-pending' },
    { section: 'project', testID: 'folder-context-defaults', screenshot: 'folder-context-node-pending' },
  ]) {
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', (error) => check(scene + ' 노드 견본 오류', false, error.message));
    await recordRows(page, section === 'project' ? summaryRows : [testID]);
    const release = await holdNodeRequests(page);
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
      const guidance = page.getByTestId(summaryRows[0]);
      const references = page.getByTestId(summaryRows[1]);
      const waitingSummary = section === 'project' ? {
        guidance: await guidance.textContent(),
        references: await references.textContent(),
        loading: await row.getByRole('progressbar').isVisible(),
      } : null;
      const waitingText = await row.textContent();
      const frame = waitingSummary ? page.getByTestId('planner-section-header-context').locator('..') : page;
      await shot(frame, screenshot);
      const responded = page.waitForResponse(delayedNodeRequest);
      release();
      await responded;
      const finalValue = row.getByText(section === 'dialogues' ? savedNode : executionLabel, { exact: true });
      await finalValue.waitFor();
      const finalText = await row.textContent();
      const changes = await page.evaluate(() => window.folderNodeValues);
      const knownLabels = Object.values(changes).flat().every((value) => !value.includes('알 수 없'));
      if (waitingSummary) {
        await shot(frame, 'folder-context-node-loaded');
        const oneLine = await finalValue.evaluate((element) => {
          const { whiteSpace, textOverflow } = getComputedStyle(element);
          return { whiteSpace, textOverflow, clipped: element.scrollWidth > element.clientWidth };
        });
        check(scene + ' 이름 조회 동안 지침과 참고 자료가 표시되고 실행 환경은 로딩 뒤 한 번에 표시된다',
          waitingSummary.loading && /결정은 실제 근거/.test(waitingSummary.guidance)
          && waitingSummary.references === '참고 자료soulstream'
          && oneLine.whiteSpace === 'nowrap' && oneLine.textOverflow === 'ellipsis'
          && (!scene.startsWith('iphone-') || oneLine.clipped)
          && knownLabels && changes[testID].join('|') === '기본 실행 환경|기본 실행 환경' + executionLabel,
          { waitingText, waitingSummary, finalText, oneLine, changes });
      } else {
        check(scene + ' ' + screenshot + ' 응답 전후 저장 노드 ID 표시',
          knownLabels && waitingText.includes(savedNode) && finalText.includes(savedNode), { waitingText, finalText, changes });
      }
    } finally {
      release();
      await page.close();
    }
  }
  await checkInheritedFolderNodes(context, base, prefix, theme, scene, { openSample, shot, check });
}

async function captureOfflineFolder(context, base, prefix, theme, shot, check, openSample) {
  const page = await context.newPage();
  try {
    await page.goto(base + prefix + 'index.html?' + new URLSearchParams({ section: 'project', theme, offlineFolderNode: '1' }));
    const row = page.getByTestId('folder-context-defaults');
    await row.getByText('public-agent · offline-node', { exact: true }).waitFor();
    await row.scrollIntoViewIfNeeded();
    check('꺼진 노드 요약에 저장된 에이전트와 노드 ID가 표시된다', true, await row.textContent());
    await shot(page.getByTestId('planner-section-header-context').locator('..'), 'folder-context-node-offline');
  } finally {
    await page.close();
  }
  for (const sample of ['folder-create', 'folder-settings']) {
    const sheet = await context.newPage();
    try {
      await openInheritedDefaults(sheet, base, prefix, theme, sample, { offlineFolderNode: '1' }, openSample);
      const row = sheet.getByTestId(inheritedDefaults);
      await row.getByText('public-agent · offline-node', { exact: true }).waitFor();
      await row.scrollIntoViewIfNeeded();
      check(sample + ' 꺼진 노드 물려받기 줄이 조회를 마친다',
        !(await sheet.getByTestId(inheritedLoading).isVisible()), await row.textContent());
      await shot(sheet, sample + '-inherit-offline');
    } finally {
      await sheet.close();
    }
  }
}

module.exports = { checkDelayedFolderNodes, captureOfflineFolder };
