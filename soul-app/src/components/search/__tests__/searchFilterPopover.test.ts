import { StyleSheet } from 'react-native';
import { resolvePopoverOffset, type AppModalPopoverAnchor } from '../../AppModalSurface';

const WINDOW_834 = { width: 834, height: 1210 };
const WINDOW_1210 = { width: 1210, height: 834 };
const GAP = 4;
const FIELD: AppModalPopoverAnchor = { x: 33, y: 109, width: 351, height: 52 };

function resolve(anchor: AppModalPopoverAnchor, window: { width: number; height: number }, hairline: number) {
  const spy = jest.spyOn(StyleSheet, 'hairlineWidth', 'get').mockReturnValue(hairline);
  try {
    const offset = resolvePopoverOffset(anchor, window, GAP);
    expect(offset).not.toBeNull();
    return offset && { top: offset.top, left: offset.left, width: offset.width };
  } finally {
    spy.mockRestore();
  }
}

test.each([0.5, 1])('필터 창은 테두리 두께 %s에서도 같은 자리에 선다', (hairline) => {
  expect(resolve(FIELD, WINDOW_834, hairline)).toEqual({ top: 165, left: 32, width: 352 });
  expect(resolve({ ...FIELD, width: 323 }, WINDOW_834, hairline)).toEqual({ top: 165, left: 32, width: 324 });
  expect(resolve({ ...FIELD, width: 539 }, WINDOW_1210, hairline)).toEqual({ top: 165, left: 212, width: 360 });
});
