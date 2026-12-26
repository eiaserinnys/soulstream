import { fireEvent, render, within } from '@testing-library/react-native';
import { CardEvidenceStrip } from '../CardEvidenceStrip';

jest.mock('react-native-webview', () => ({ WebView: () => null }));
jest.mock('../../AttachmentPreviewModal', () => ({ AttachmentPreviewModal: (props: any) => require('react').createElement('Preview', props) }));

const item = (id: number, display: string, evidence: any[]) => ({ id, title: `항목 ${id}`, display, evidence, state: 'done', result: null, caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null }) as any;
const image = (label: string) => ({ type: 'image', label, url: `https://example.com/${label}.png` });
const video = (label: string, posterUrl: string | null, durationMs: number | null) => ({ type: 'link', label, url: `https://example.com/${label}.mp4`, attachment_id: label, descriptor: { name: label, mime_type: 'video/mp4', byte_size: 10, preview_kind: 'info' }, read_context: { type: 'card', id: 'c1' }, previewUrl: null, originalUrl: `https://example.com/${label}.mp4`, posterUrl, durationMs });
const props = { cardId: 'c1', pendingConfirmations: {}, tablet: true };

test('증거가 없거나 버린 항목만 있으면 띠가 없다', () => {
  const screen = render(<CardEvidenceStrip {...props} items={[]} />);
  expect(screen.queryByTestId('card-evidence-strip')).toBeNull();
  screen.rerender(<CardEvidenceStrip {...props} items={[item(1, 'dropped', [image('버림')])]} />);
  expect(screen.queryByTestId('card-evidence-strip')).toBeNull();
});

test('폰은 접힘, 인라인은 펼침이며 카드가 바뀌면 기본값으로 돌아간다', () => {
  const entries = [item(1, 'reported', [image('그림')])];
  const screen = render(<CardEvidenceStrip {...props} tablet={false} items={entries} />);
  expect(screen.getByText('증거 1건')).toBeTruthy();
  expect(screen.queryByTestId('card-evidence-row')).toBeNull();
  fireEvent.press(screen.getByLabelText('펼치기'));
  expect(screen.getByLabelText('접기')).toBeTruthy();
  expect(screen.getByTestId('card-evidence-row')).toBeTruthy();
  screen.rerender(<CardEvidenceStrip {...props} cardId="c2" tablet={false} items={entries} />);
  expect(screen.queryByTestId('card-evidence-row')).toBeNull();
  screen.rerender(<CardEvidenceStrip {...props} cardId="c3" items={entries} />);
  expect(screen.getByTestId('card-evidence-row')).toBeTruthy();
});

test('영상 포스터, 재생 표시와 길이를 표시하고 포스터가 없으면 칩이다', () => {
  const screen = render(<CardEvidenceStrip {...props} items={[item(1, 'reported', [video('짧은 영상', 'https://example.com/a.png', 59000), video('긴 영상', 'https://example.com/b.png', 3723000), video('길이 없음', 'https://example.com/c.png', null), video('포스터 없음', null, null)])]} />);
  expect(screen.getByText('0:59')).toBeTruthy();
  expect(screen.getByText('1:02:03')).toBeTruthy();
  expect(screen.getAllByTestId('card-evidence-play')).toHaveLength(3);
  expect(screen.getByTestId('card-evidence-chip-포스터 없음')).toBeTruthy();
  expect(within(screen.getByTestId('card-evidence-thumb-길이 없음')).queryByTestId('card-evidence-duration')).toBeNull();
});

test('미확인 다음 확인, 썸네일 다음 칩 순서로 표시한다', () => {
  const link = { type: 'link', label: '링크', url: 'https://example.com' };
  const screen = render(<CardEvidenceStrip {...props} items={[item(1, 'confirmed', [image('확인')]), item(2, 'reported', [link, image('미확인')]), item(3, 'dropped', [image('버림')])]} />);
  const row = screen.getByTestId('card-evidence-row');
  const labels = within(row).getAllByRole('button').map(node => node.props.accessibilityLabel);
  expect(labels).toEqual(['미확인', '확인', '링크']);
  expect(screen.queryByText('항목 2')).toBeNull();
  expect(screen.queryByText('고칠 점 남기기')).toBeNull();
});

test('썸네일을 누르면 띠의 전체 순서와 시작 위치로 미리보기한다', () => {
  const screen = render(<CardEvidenceStrip {...props} items={[item(1, 'reported', [image('첫째'), image('둘째')])]} />);
  fireEvent.press(screen.getByLabelText('둘째'));
  const preview = screen.UNSAFE_getByType('Preview' as any);
  expect(preview.props.items.map((entry: any) => entry.name)).toEqual(['첫째', '둘째']);
  expect(preview.props.initialIndex).toBe(1);
});

const attachmentImage = (id: string, label: string, card = 'c1') => ({
  type: 'image' as const,
  label,
  url: `https://example.com/${encodeURIComponent(id)}.png`,
  attachment_id: id,
  descriptor: {
    attachment_id: id,
    name: `${label}.png`,
    mime_type: 'image/png',
    byte_size: 12,
    checksum_sha256: null,
    width: 10,
    height: 10,
    preview_kind: 'image' as const,
    preview_mime_type: 'image/png',
  },
  read_context: { type: 'card' as const, id: card },
  previewUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=${card}`,
  originalUrl: `/api/attachments/${encodeURIComponent(id)}/content?context_type=card&context_id=${card}&download=true`,
});

test('중복 첨부 12건에서 7번째 슬롯은 6번째로 열리고 슬롯 key가 모두 다르다', () => {
  const evidence = Array.from({ length: 12 }, (_, index) => {
    const id = index === 0 || index === 6 ? 'dup-a' : index === 3 || index === 7 ? 'dup-b' : `asset-${index}`;
    return attachmentImage(id, `그림 ${index}`);
  });
  const screen = render(<CardEvidenceStrip {...props} items={[item(1, 'reported', evidence)]} />);
  fireEvent.press(screen.getByLabelText('그림 6'));
  const preview = screen.UNSAFE_getByType('Preview' as any);
  expect(preview.props.items).toHaveLength(12);
  expect(preview.props.initialIndex).toBe(6);
  expect(new Set(preview.props.items.map((entry: any) => entry.key)).size).toBe(12);
  expect(preview.props.items[6].key).toContain('dup-a#6');
  expect(preview.props.items[6].source).toMatchObject({
    kind: 'ready',
    attachmentId: 'dup-a',
    previewUrl: '/api/attachments/dup-a/content?context_type=card&context_id=c1',
    originalUrl: '/api/attachments/dup-a/content?context_type=card&context_id=c1&download=true',
  });
});

test('보이지 않는 증거를 건너뛴 뒤 entries 기준 인덱스로 열고, 같은 객체가 중복해도 누른 슬롯을 연다', () => {
  const externalVideo = {
    type: 'link' as const,
    label: '바깥 영상',
    url: 'https://outside.test/video.mp4',
    descriptor: { name: 'video.mp4', mime_type: 'video/mp4', byte_size: 10, preview_kind: 'info' as const },
    posterUrl: 'https://example.com/poster.png',
    durationMs: null,
  };
  const visible = attachmentImage('visible', '보이는 그림');
  const screen = render(<CardEvidenceStrip {...props} items={[item(1, 'reported', [externalVideo, visible])]} />);
  fireEvent.press(screen.getByLabelText('보이는 그림'));
  const preview = screen.UNSAFE_getByType('Preview' as any);
  expect(preview.props.items).toHaveLength(1);
  expect(preview.props.initialIndex).toBe(0);

  const duplicate = attachmentImage('same', '같은 그림');
  const screen2 = render(<CardEvidenceStrip {...props} items={[item(1, 'reported', [duplicate, duplicate])]} />);
  fireEvent.press(screen2.getAllByLabelText('같은 그림')[1]);
  const preview2 = screen2.UNSAFE_getByType('Preview' as any);
  expect(preview2.props.items).toHaveLength(2);
  expect(preview2.props.initialIndex).toBe(1);
  expect(new Set(preview2.props.items.map((entry: any) => entry.key)).size).toBe(2);
});
