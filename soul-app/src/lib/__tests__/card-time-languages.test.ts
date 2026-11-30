import { appI18n, applyLanguage } from '../../i18n/appI18n';
import { cardAskPreview, cardItemTargetText, cardProgressText, formatCardTime, summarizeCardItems } from '../card-check-item-summary';
import { formatRelativeTime } from '../relative-time';
import { formatReturnTime } from '../pas-report-thread-model';

const afternoon = new Date(2026, 10, 30, 14, 5);
const NOW = Date.parse('2026-07-18T12:00:00.000Z');
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const spoken = () => [
  formatCardTime(afternoon.toISOString()),
  cardItemTargetText(3, 'Table'), cardItemTargetText(4),
  cardProgressText({ ...summarizeCardItems(), needsReview: 1, confirmed: 2 }),
  cardAskPreview(1, 'Please check'),
  formatRelativeTime(ago(0), NOW), formatRelativeTime(ago(1), NOW), formatRelativeTime(ago(18), NOW),
  formatRelativeTime(ago(180), NOW), formatRelativeTime(ago(2 * 24 * 60), NOW),
  formatReturnTime(new Date(2026, 11, 1, 19, 0).getTime(), afternoon.getTime()),
];

afterEach(() => { applyLanguage('ko'); });

test('Korean card times and summaries stay as they were', () => {
  expect(spoken()).toEqual([
    '14:05', '대상: 3 Table', '대상: 4', '볼 것 1, 확인 2', '볼 것 1, Please check',
    '방금 전', '1분 전', '18분 전', '3시간 전', '2일 전', '내일 19:00',
  ]);
});

test.each(['en', 'ja', 'zh-Hans'] as const)('%s card times and summaries have no Korean and keep the 24-hour clock', language => {
  applyLanguage(language);
  expect(appI18n.language).toBe(language);
  const lines = spoken();
  expect(lines.filter(line => /[가-힣]/.test(line))).toEqual([]);
  expect(lines[0]).toBe('14:05');
  expect(lines.at(-1)).toContain('19:00');
});
