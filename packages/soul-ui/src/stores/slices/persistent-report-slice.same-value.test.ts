import { expect, it } from 'vitest';
import { createStore } from 'zustand/vanilla';
import { createPersistentReportSlice } from './persistent-report-slice';
import type { DashboardActions, DashboardState } from '../dashboard-store-types';
import type { PersistentReportEntry } from '@soulstream/wire-schema/persistent-report';

it('retains equal report entries and changes only the affected entry', () => {
  const store = createStore<DashboardState & DashboardActions>()(createPersistentReportSlice as never);
  const entries = [{ key: 'one', title: 'One' }, { key: 'two', title: 'Two' }] as PersistentReportEntry[];
  store.getState().setPersistentReport('s', entries);
  const before = store.getState();
  store.getState().setPersistentReport('s', JSON.parse(JSON.stringify(entries)));
  expect(store.getState()).toBe(before);
  store.getState().setPersistentReport('s', [{ ...entries[0], title: 'Changed' }, { ...entries[1] }]);
  const after = store.getState().persistentReports.s!;
  expect(after[0]).not.toBe(entries[0]); expect(after[1]).toBe(entries[1]);
});
