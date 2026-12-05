import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { CardQuestionBody } from '../CardQuestionBlock';
import { AttachmentPreviewModal } from '../../AttachmentPreviewModal';
import { useSettingsStore } from '../../../store/settingsStore';
import { useAuthStore } from '../../../store/authStore';

const mockOpenContentLink = jest.fn();
const mockSaveOriginal = jest.fn(async (..._args: unknown[]) => 'shared');
jest.mock('../../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => mockOpenContentLink }));
jest.mock('../../AttachmentPreviewModal', () => {
  const actual = jest.requireActual('../../AttachmentPreviewModal');
  return { ...actual, AttachmentPreviewModal: (props: object) => require('react').createElement(actual.AttachmentPreviewModal,
    { ...props, onSaveOriginal: mockSaveOriginal }) };
});
jest.mock('react-native-enriched-markdown', () => ({
  EnrichedMarkdownText: (props: { markdown?: string }) => require('react').createElement(require('react-native').Text, null, props.markdown),
}));
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');

const asset = (type: 'image' | 'link', id: string) => ({
  type, label: id, url: `/api/attachments/${id}/content`, attachment_id: id,
  previewUrl: type === 'image' ? `/api/attachments/${id}/preview` : null,
  originalUrl: `/api/attachments/${id}/content?download=true`, read_context: { type: 'card' as const, id: 'card' },
  descriptor: { attachment_id: id, name: type === 'image' ? 'image.png' : 'file.bin',
    mime_type: type === 'image' ? 'image/png' : 'application/octet-stream', byte_size: 100,
    checksum_sha256: null, width: null, height: null, preview_kind: type === 'image' ? 'image' as const : 'info' as const, preview_mime_type: null },
});

const image = asset('image', 'image');
const file = asset('link', 'file');
const link = { type: 'link' as const, label: '단순 링크', url: 'https://example.test/file' };
const view = { id: 'q', title: null, background: '배경', kind: 'request' as const, options: [],
  attachments: [image, file, link], thread: [], open: true, selectedOption: null, answer: null, revisedAt: null, awaitingAgent: false };

beforeEach(() => {
  mockOpenContentLink.mockClear();
  mockSaveOriginal.mockClear();
  useSettingsStore.setState({ serverUrl: 'https://app.test' });
  useAuthStore.setState({ jwt: 'fixture-token' });
});

test.each([[image, 0], [file, 1]] as const)('질문 첨부 $label의 원본을 저장한다', async (attachment, index) => {
  const screen = render(<CardQuestionBody view={view} cardId="card" portraitUri={null} onChoose={() => {}} />);
  fireEvent.press(screen.getByLabelText(attachment.label));
  const modal = screen.UNSAFE_getByType(AttachmentPreviewModal);
  expect(modal.props.item.key).toBe(attachment.attachment_id);
  expect(modal.props.items.map((item: { key: string }) => item.key)).toEqual(['image', 'file']);
  expect(modal.props.initialIndex).toBe(index);
  fireEvent.press(screen.getByLabelText('원본 저장'));
  await waitFor(() => expect(mockSaveOriginal.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
    key: attachment.attachment_id, source: expect.objectContaining({ originalUrl: attachment.originalUrl }),
  })));
});

test('단순 링크는 기존 링크 열기를 사용한다', () => {
  const screen = render(<CardQuestionBody view={view} cardId="card" portraitUri={null} onChoose={() => {}} />);
  fireEvent.press(screen.getByLabelText(link.label));
  expect(mockOpenContentLink).toHaveBeenCalledWith(link.url, link.label);
});

test('다른 카드 문맥의 첨부는 저장할 수 없다', () => {
  const other = { ...image, read_context: { type: 'card' as const, id: 'other-card' } };
  const screen = render(<CardQuestionBody view={{ ...view, attachments: [other] }} cardId="card" portraitUri={null} onChoose={() => {}} />);
  fireEvent.press(screen.getByLabelText(other.label));
  expect(screen.UNSAFE_getByType(AttachmentPreviewModal).props.item).toEqual(expect.objectContaining({
    readContext: { type: 'card', id: 'card' }, source: { kind: 'unavailable', availability: 'unavailable' },
  }));
  expect(screen.queryByLabelText('원본 저장')).toBeNull();
});
