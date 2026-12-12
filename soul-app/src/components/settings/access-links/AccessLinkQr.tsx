import { useMemo, useState } from 'react';
import { View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { encode } from 'uqr';

const QUIET_ZONE = 4;
const MAX_SIZE = 280;
const FALLBACK_SIZE = 240;
// 읽는 쪽이 대비를 기대하는 부호 자체의 색이라 테마를 따르지 않는다. 어두운 테마에서도 바탕은 흰색이다.
const LIGHT = '#ffffff';
const DARK = '#000000';

/** 가로로 이어진 검은 칸을 한 획으로 묶은 경로. 칸 하나가 1x1이다. */
function modulesPath(data: boolean[][]) {
  const strokes: string[] = [];
  data.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (!row[x]) { x += 1; continue; }
      let end = x;
      while (end < row.length && row[end]) end += 1;
      strokes.push(`M${x} ${y}h${end - x}v1h-${end - x}z`);
      x = end;
    }
  });
  return strokes.join('');
}

/** 접속 링크 URL의 QR. 칸 하나가 정수 px이 되는 크기로 그려 가장자리가 번지지 않는다. */
export function AccessLinkQr({ value, label, testID }: { value: string; label: string; testID?: string }) {
  const [available, setAvailable] = useState(FALLBACK_SIZE);
  const qr = useMemo(() => encode(value, { ecc: 'M', border: QUIET_ZONE }), [value]);
  const path = useMemo(() => modulesPath(qr.data), [qr]);
  const cell = Math.max(1, Math.floor(Math.min(available, MAX_SIZE) / qr.size));
  const side = cell * qr.size;
  return <View style={{ alignItems: 'center' }} onLayout={event => setAvailable(event.nativeEvent.layout.width)}>
    <View testID={testID} accessible accessibilityRole="image" accessibilityLabel={label} style={{ width: side, height: side }}>
      <Svg width={side} height={side} viewBox={`0 0 ${qr.size} ${qr.size}`}>
        <Rect width={qr.size} height={qr.size} fill={LIGHT} />
        <Path d={path} fill={DARK} />
      </Svg>
    </View>
  </View>;
}
