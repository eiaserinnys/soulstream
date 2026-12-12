import { View } from 'react-native';
import { render } from '@testing-library/react-native';
import { RADIUS_SCALE } from '../../../../theme/tokens';
import { UsageStackedBars } from '../UsageStackedBars';

test('막대 트랙은 mark 반경을 쓴다', () => {
  const screen = render(<UsageStackedBars testID="chart" measure="tokens" buckets={[{ id: 'one', label: '1', description: '1', selectable: true, availability: 'available', segments: [{ id: 'a', label: 'A', value: 10, color: 'red' }] }]} />);
  const track = screen.UNSAFE_root.findAllByType(View).find(node => node.props.style?.width === '80%' && node.props.style?.overflow === 'hidden');
  expect(track).toBeDefined();
  expect(track!.props.style.borderRadius).toBe(RADIUS_SCALE.mark);
  expect(track!.props.style.borderRadius).not.toBe(RADIUS_SCALE.capsule);
});
