import { readFile, readdir } from 'node:fs/promises';
import { expect,it } from 'vitest';
import { generateCardStateDocument, cardPromisesJson } from '../src/cards/state/card_charts.js';
it('regenerates the committed decision charts, board table and permissions without a diff',async()=>{
 const result=generateCardStateDocument();
 expect(result.markdown).toBe(await readFile(new URL('../../docs/cards/card-state.md',import.meta.url),'utf8'));
 for(const chart of result.charts){
 expect(chart.warnings).toEqual([]);
 expect(chart.mermaid+'\n').toBe(await readFile(new URL(`../../docs/cards/generated/${chart.id}.mmd`,import.meta.url),'utf8'));
 }
 expect(cardPromisesJson(result.report)).toBe(await readFile(new URL('../../docs/cards/generated/promises.json',import.meta.url),'utf8'));
 expect(result.markdown).toContain('주체 관계별 권한');
 expect(result.markdown).toContain('판에 오르는 장');
 expect(result.markdown).not.toMatch(/동작 기준 커밋|c8b9c745a/);
 expect(result.markdown).toContain('card-state-observations.json');
 expect(result.charts[0]!.mermaid).not.toContain('originalLive');
},300000);
it('keeps only generator outputs in the generated folder',async()=>{
 const result=generateCardStateDocument();
 const expected=[...result.charts.map(chart=>`${chart.id}.mmd`),'promises.json'].sort();
 expect((await readdir(new URL('../../docs/cards/generated/',import.meta.url))).sort()).toEqual(expected);
},300000);
