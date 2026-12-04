import { render, waitFor } from '@testing-library/react-native';
import { CardDetailContent } from '../CardDetailSheet';

jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-image-picker', () => ({ requestMediaLibraryPermissionsAsync: jest.fn(), launchImageLibraryAsync: jest.fn() }));
jest.mock('expo-document-picker', () => ({ getDocumentAsync: jest.fn() }));
jest.mock('react-native-webview', () => ({ WebView: () => null }));
const item = (id: number, display: string, evidence: any[]) => ({ id, title: `항목 ${id}`, display, evidence, state: 'done', result: null, caveat: null, rev: 1, confirmed: null, fixOpen: 0, reopened: null, from: null, createdAt: '', reportedAt: null });

test('검수 대기 상세에 결재와 증거만 표시한다', async () => {
  const card = { id: 'c1', folderId: 'f1', title: '검수할 카드', request: '', brief: '', status: 'review', blockedKind: null, version: 1,
    now: { text: '현재 상황', turn: 'agent', ask: null, updatedAt: '', sessionId: 's1' },
    items: [item(1, 'reported', [{ type: 'link', url: 'https://example.com', label: '증거' }]), item(2, 'dropped', [{ type: 'link', url: 'https://example.com', label: '제외' }]), item(3, 'todo', [])] };
  const api = { getCard: jest.fn().mockResolvedValue({ card, sessions: [], reports: [], questions: [], comments: [] }) };
  const screen = render(<CardDetailContent api={api as any} cardId="c1" onClose={() => {}} />);
  await waitFor(() => expect(screen.getByTestId('card-detail-title')).toBeTruthy());
  expect(screen.getByText('완료')).toBeTruthy();
  expect(screen.getByText('보류')).toBeTruthy();
  expect(screen.queryByTestId('card-detail-now')).toBeNull();
  expect(screen.getByTestId('card-evidence-item-1')).toBeTruthy();
  expect(screen.queryByTestId('card-evidence-item-2')).toBeNull();
  expect(screen.queryByTestId('card-evidence-item-3')).toBeNull();
});
