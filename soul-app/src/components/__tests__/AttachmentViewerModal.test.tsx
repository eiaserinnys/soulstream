import { fireEvent, render } from '@testing-library/react-native';
import type { AttachmentView } from '../../lib/attachment-view';
import { ImageViewerModal } from '../ImageViewerModal';

function imageItem(key: string, index: number): AttachmentView {
  return {
    key,
    name: `file-${index}.png`,
    mimeType: 'image/png',
    byteSize: 10,
    previewKind: 'image',
    source: {
      kind: 'ready',
      attachmentId: key,
      previewUrl: null,
      originalUrl: `https://test/${index}.png`,
    },
  };
}

function duplicateItems(): AttachmentView[] {
  return Array.from({ length: 12 }, (_, index) => {
    const key = index === 0 || index === 6 ? 'dup-a'
      : index === 3 || index === 7 ? 'dup-b'
        : `item-${index}`;
    return imageItem(key, index);
  });
}

test('중복 attachment_id 12건에서도 뷰어 페이지가 1/12부터 12/12까지 되돌아가지 않는다', () => {
  const items = duplicateItems();
  const screen = render(<ImageViewerModal
    variant="chatRefined"
    sources={items.map((item) => ({ uri: item.source.kind === 'ready' ? item.source.originalUrl : '' }))}
    items={items}
    initialIndex={0}
    onClose={jest.fn()}
    filenames={items.map((item) => item.name)}
  />);
  const indexLabel = () => screen.getByTestId('chat-image-viewer-index').props.children.join('');
  expect(indexLabel()).toBe('1 / 12');

  for (let index = 1; index < 12; index += 1) {
    fireEvent.press(screen.getByTestId('chat-image-viewer-next'));
    expect(indexLabel()).toBe(`${index + 1} / 12`);
    expect(screen.getByText(items[index].name)).toBeTruthy();
  }
});

test('앞에 새 항목이 추가되어도 현재 보고 있던 첨부를 유지한다', () => {
  const items = [imageItem('a', 0), imageItem('b', 1)];
  const added = imageItem('x', 2);
  const sources = items.map((item) => ({ uri: item.source.kind === 'ready' ? item.source.originalUrl : '' }));
  const screen = render(<ImageViewerModal
    variant="chatRefined"
    sources={sources}
    items={items}
    initialIndex={0}
    onClose={jest.fn()}
    filenames={items.map((item) => item.name)}
  />);
  fireEvent.press(screen.getByTestId('chat-image-viewer-next'));
  expect(screen.getByTestId('chat-image-viewer-index').props.children.join('')).toBe('2 / 2');
  expect(screen.getByText('file-1.png')).toBeTruthy();

  screen.rerender(<ImageViewerModal
    variant="chatRefined"
    sources={[added, ...items].map((item) => ({ uri: item.source.kind === 'ready' ? item.source.originalUrl : '' }))}
    items={[added, ...items]}
    initialIndex={0}
    onClose={jest.fn()}
    filenames={[added, ...items].map((item) => item.name)}
  />);
  expect(screen.getByTestId('chat-image-viewer-index').props.children.join('')).toBe('3 / 3');
  expect(screen.getByText('file-1.png')).toBeTruthy();
});
