import { retainEqualValue } from '../../lib/structural-sharing';
import type { StateCreator } from 'zustand';
import type { DashboardActions, DashboardState } from '../dashboard-store-types';

type Slice = Pick<DashboardState, 'persistentReports' | 'persistentReportMachineClosed'> & Pick<DashboardActions, 'setPersistentReport' | 'setPersistentReportMachineClosed'>;
/** Server report projection. A delayed REST/DELETE response may only replace its own baseline. */
export const createPersistentReportSlice: StateCreator<DashboardState & DashboardActions, [], [], Slice> = set => ({
  persistentReports: {},
  setPersistentReport: (sessionId, entries, expected) => set(state => {
    const current = state.persistentReports[sessionId];
    if (expected && current !== expected.current) return state;
    const retained = retainEqualValue(current, entries);
    if (current === retained) return state;
    return { persistentReports: { ...state.persistentReports, [sessionId]: retained } };
  }),
  persistentReportMachineClosed: {},
  setPersistentReportMachineClosed: (sessionId, cards, expected) => set(state => {
    const current = state.persistentReportMachineClosed[sessionId];
    if (expected && current !== expected.current) return state;
    const retained = retainEqualValue(current, cards);
    if (current === retained) return state;
    return { persistentReportMachineClosed: { ...state.persistentReportMachineClosed, [sessionId]: retained } };
  }),
});
