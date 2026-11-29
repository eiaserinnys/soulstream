import { describe, expect, it } from 'vitest';
import { barRatio, chartTicks, routePaths } from '../src/index.js';

describe('보여 주기 공용 배치', () => {
  it('% 자료에 120이 있으면 눈금이 120 이상까지 간다', () => {
    expect(chartTicks(22, 120, '%').at(-1)).toBeGreaterThanOrEqual(120);
  });

  it('0~100 안의 % 자료는 0, 50, 100 눈금이다', () => {
    expect(chartTicks(22, 80, '%')).toEqual([0, 50, 100]);
  });

  it('최댓값보다 큰 막대 값은 칸을 넘지 않는다', () => {
    expect(barRatio(120, 100)).toBe(1);
  });

  it('이웃 칸 선은 앞 칸 오른쪽 끝에서 다음 칸 왼쪽 끝으로 간다', () => {
    const cells = new Map([
      ['a', { col: 1, row: 1, box: { x: 0, y: 0, width: 100, height: 40 } }],
      ['b', { col: 2, row: 1, box: { x: 132, y: 0, width: 100, height: 40 } }],
    ]);
    const [path] = routePaths([{ from: 'a', to: 'b' }], cells, 2, 1, { x: 0, y: 0 }, 32);
    const points = path!.d.replace('M ', '').split(' L ').map(point => point.split(' ').map(Number));
    expect(points[0]![0]).toBeGreaterThanOrEqual(100);
    expect(points[0]![0]).toBeLessThan(132);
    expect(points.at(-1)![0]).toBeLessThanOrEqual(132);
    expect(points.at(-1)![0]).toBeGreaterThan(100);
    expect(points[0]![1]).toBe(20);
    expect(points.at(-1)![1]).toBe(20);
  });
});
