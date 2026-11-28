import { act, fireEvent, render, within } from '@testing-library/react-native';
import { ChatUiControllerProvider, type AppendGeneratedText } from '../ChatUiControllerProvider';
import { ChatUiMessage } from '../ChatUiMessage';
import { ChatUiNotice } from '../ChatUiNotice';
import { chatUiFixtureEvent } from '../../../component-review/chat-ui-fixtures';
import { displayMediaDocument, displayWorstDocuments } from '../../../../../packages/chat-ui/fixtures/display-documents';
import { AttachmentReadContextProvider } from '../../../navigation/ContentLinkContexts';
import { useSettingsStore } from '../../../store/settingsStore';
import { useAuthStore } from '../../../store/authStore';

jest.mock('react-native-enriched-markdown', () => {
  const React = require('react'); const { Text } = require('react-native');
  return { EnrichedMarkdownText: (props: any) => React.createElement(Text, { ...props, testID: 'assistant-markdown' }, props.markdown) };
});
jest.mock('@expo/vector-icons/Ionicons', () => 'Ionicons');
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn(() => Promise.resolve()) }));
jest.mock('react-native-svg', () => {
  const React = require('react'); const { View } = require('react-native');
  const part = (name: string) => (props: any) => React.createElement(View, { ...props, svgPart: name }, props.children);
  return { __esModule: true, default: part('Svg'), Svg: part('Svg'), Path: part('Path'), Line: part('Line'), Polyline: part('Polyline'),
    Circle: part('Circle'), Defs: part('Defs'), Marker: part('Marker'), G: part('G'), Rect: part('Rect') };
});
jest.mock('react-native-webview', () => {
  const React = require('react'); const { View } = require('react-native');
  return { WebView: (props: any) => React.createElement(View, { ...props, testID: 'chat-ui-html-webview' }) };
});
jest.mock('../../ImageViewerModal', () => {
  const React = require('react'); const { View } = require('react-native');
  return { ImageViewerModal: (props: any) => React.createElement(View, { ...props, testID: 'image-viewer-modal' }) };
});
jest.mock('../../../lib/attachment-image-size', () => ({ getAttachmentImageSize: jest.fn(() => new Promise(() => {})) }));
jest.mock('../../../lib/attachment-focus', () => ({ restoreAttachmentFocus: jest.fn() }));
const mockOpenLink = jest.fn(() => Promise.resolve());
jest.mock('../../../hooks/useOpenContentLink', () => ({ useOpenContentLink: () => mockOpenLink }));

const append = jest.fn<ReturnType<AppendGeneratedText>, Parameters<AppendGeneratedText>>(() => ({ ok: true }));
function sample(document: unknown) {
  return <AttachmentReadContextProvider context={{ type: 'session', id: 'session-one' }}>
    <ChatUiControllerProvider sessionId="session-one" appendGeneratedText={append}>
      <ChatUiMessage event={chatUiFixtureEvent('normal', { document })} />
      <ChatUiNotice />
    </ChatUiControllerProvider>
  </AttachmentReadContextProvider>;
}
function layout(screen: ReturnType<typeof render>, width: number) {
  fireEvent(screen.getByTestId('chat-ui-rich'), 'layout', { nativeEvent: { layout: { x: 0, y: 0, width, height: 800 } } });
}
afterEach(() => { jest.clearAllMocks(); });

test('보여 주기 부품과 조작 부품이 섞인 문서를 부품으로 그리고 버튼도 동작한다', async () => {
  const base = chatUiFixtureEvent('normal', { document: displayWorstDocuments.qMixed });
  const event = { ...base, data: { ...base.data, content: '저장된 대체 글' } };
  const screen = render(<ChatUiControllerProvider sessionId="session-one" appendGeneratedText={append}>
    <ChatUiMessage event={event} /><ChatUiNotice />
  </ChatUiControllerProvider>);
  expect(screen.queryByText('저장된 대체 글')).toBeNull();
  expect(screen.getByText('38')).toBeTruthy();
  expect(screen.getByText('eiaserinnys')).toBeTruthy();
  expect(screen.getByText('검수 대기')).toBeTruthy();
  await act(async () => fireEvent.press(screen.getByLabelText('값 복사')));
  expect(screen.getByText('현재 값 복사됨')).toBeTruthy();
});

test('작은 HTML은 스크립트, 파일, 바깥 이동을 막은 WebView로 그린다', () => {
  const screen = render(sample({ schema_version: 1, body: [{ id: 'html', kind: 'html', height: 140, alt: '작은 보고', html: '<p>정적 보고</p>' }] }));
  const view = screen.getByTestId('chat-ui-html-webview');
  expect(view.props.javaScriptEnabled).toBe(false);
  expect(view.props.allowFileAccess).toBe(false);
  expect(view.props.originWhitelist).toEqual(['about:blank']);
  expect(view.props.onShouldStartLoadWithRequest({ url: 'about:blank' })).toBe(true);
  expect(view.props.onShouldStartLoadWithRequest({ url: 'https://example.com/' })).toBe(false);
  expect(view.props.source.html).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"`);
  expect(view.props.source.html).toContain('<p>정적 보고</p>');
});

test('그림은 세션 문맥 첨부 주소와 Bearer 머리로 그리고 누르면 확대한다', () => {
  useSettingsStore.setState({ serverUrl: 'https://soul.example' });
  useAuthStore.setState({ jwt: 'jwt-token' });
  const screen = render(sample({ schema_version: 1, body: [{ id: 'img', kind: 'image', attachment_id: 'att-1', alt: '노드 그림', caption: '설명 글' }] }));
  expect(screen.getByText('설명 글')).toBeTruthy();
  fireEvent.press(screen.getByLabelText('노드 그림 크게 보기'));
  expect(screen.getByTestId('image-viewer-modal').props.sources[0]).toEqual({
    uri: 'https://soul.example/api/attachments/att-1/content?context_type=session&context_id=session-one',
    headers: { Authorization: 'Bearer jwt-token' },
  });
});

test('그림 확대 보기 머리글은 주소 끝 조각이 아니라 그림 설명이다', () => {
  const screen = render(sample(displayMediaDocument));
  expect(screen.queryByTestId('chat-ui-image-landscape-picture-caption')).toBeNull();
  fireEvent.press(screen.getByLabelText('가로 그림 크게 보기'));
  const titles = screen.getByTestId('image-viewer-modal').props.filenames;
  expect(titles).toEqual(['가로 그림']);
  expect(titles).not.toContain('content');
});

test('답변 폭 400과 800에서 비교와 4열 흐름 배치가 바뀌고 표 첫 열은 가로 스크롤 밖에 있다', () => {
  const document = { schema_version: 1, body: [
    { id: 'cmp', kind: 'compare', columns: [{ id: 'a', title: '가', items: [{ text: '하나' }] }, { id: 'b', title: '나', items: [{ text: '둘' }] }] },
    displayWorstDocuments.qOverflow.body.find(node => node.id === 'w_flow'),
    { id: 'tbl', kind: 'table', columns: [{ key: 'name', label: '이름' }, { key: 'n', label: '수', type: 'number' }], rows: [{ name: '첫 칸', n: 3 }] },
  ] };
  const screen = render(sample(document));
  layout(screen, 400);
  expect(screen.getByTestId('chat-ui-compare-cmp').props.style).toEqual(expect.objectContaining({ flexDirection: 'column' }));
  expect(screen.getByTestId('chat-ui-flow-w_flow').props['aria-valuetext']).toBe('transposed');
  layout(screen, 800);
  expect(screen.getByTestId('chat-ui-compare-cmp').props.style).toEqual(expect.objectContaining({ flexDirection: 'row' }));
  expect(screen.getByTestId('chat-ui-flow-w_flow').props['aria-valuetext']).toBe('wide');
  const fixed = screen.getByTestId('chat-ui-table-fixed-tbl');
  const scroll = screen.getByTestId('chat-ui-table-scroll-tbl');
  expect(scroll.props.horizontal).toBe(true);
  expect(within(fixed).getByText('첫 칸')).toBeTruthy();
  expect(within(scroll).queryByText('첫 칸')).toBeNull();
  expect(within(scroll).getByText('3')).toBeTruthy();
});
