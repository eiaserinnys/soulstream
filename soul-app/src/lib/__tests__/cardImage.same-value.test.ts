import { cardImageSource } from '../card-image-source';

test('같은 URI와 헤더는 같은 이미지 source를 쓴다', () => {
  const first = cardImageSource('/photo.png', 'https://cards.test', 'token');
  expect(cardImageSource('https://cards.test/photo.png', 'https://cards.test', 'token')).toBe(first);
  expect(cardImageSource('/photo.png', 'https://cards.test', 'other')).not.toBe(first);
});
