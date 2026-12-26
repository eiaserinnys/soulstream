import { Text } from 'react-native';
import { render, waitFor } from '@testing-library/react-native';
import { useChatImageMetadata, type ChatRefinedGalleryItem } from '../AttachmentImage';
import { chatImageSource } from '../../lib/chat-image-source';

const SERVER = 'https://metadata-cache.test';
const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

function MetadataHarness({ images }: { images: ChatRefinedGalleryItem[] }) {
  const resolved = useChatImageMetadata(images, SERVER);
  return <Text testID="metadata">{resolved.map((image) => `${image.mimeType ?? ''}|${image.byteSize ?? ''}`).join(',')}</Text>;
}

test('/files HEAD 메타 조회는 같은 첨부의 맥락이 달라도 한 번만 하고 결과를 재사용한다', async () => {
  const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValue({
    ok: true,
    status: 200,
    headers: new Headers({
      'content-type': 'image/png; charset=binary',
      'content-disposition': 'inline; filename="photo.png"',
      'content-length': '42',
    }),
  } as Response);
  const first = chatImageSource('/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fphoto.png&context_type=card&context_id=c1', SERVER, 'jwt', 'ios');
  const second = chatImageSource('/api/attachments/files?nodeId=n1&path=%2Fincoming%2Fphoto.png&context_type=card&context_id=c2', SERVER, 'jwt', 'ios');
  const screen = render(<MetadataHarness images={[{ source: first, filename: 'photo.png' }, { source: second, filename: 'photo.png' }]} />);

  await waitFor(() => expect(screen.getByTestId('metadata').props.children).toBe('image/png|42,image/png|42'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock).toHaveBeenCalledWith(first.uri, { method: 'HEAD', headers: first.headers });

  screen.unmount();
  const remounted = render(<MetadataHarness images={[{ source: second, filename: 'photo.png' }]} />);
  await waitFor(() => expect(remounted.getByTestId('metadata').props.children).toBe('image/png|42'));
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
