import { hasPlannerAccess } from '../../components/settings/useDashboardAdminStatus';
import { canEditFolder, canManageFolder, isRegularFolder } from '../planner-access';

test.each([
  [{ isAdmin: true, canUsePlanner: true }, true],
  [{ isAdmin: false, canUsePlanner: true }, true],
  [{ isAdmin: false, canUsePlanner: false }, false],
  [{ isAdmin: true }, true],
  [{ isAdmin: false }, false],
  [null, false],
] as const)('Planner access for %j is %s', (user, enabled) => {
  expect(hasPlannerAccess(user)).toBe(enabled);
});
test('only editable destinations and manageable sources are offered', () => {
  const levels = { a: 'view', b: 'use', c: 'edit', d: 'manage' } as const;
  expect(['a','b','c','d','unknown'].filter(id => canEditFolder(levels,id))).toEqual(['c','d']);
  expect(['a','b','c','d','unknown'].filter(id => canManageFolder(levels,id))).toEqual(['d']);
  expect(canManageFolder(null, 'a')).toBe(true);
  expect(canEditFolder(undefined, 'a')).toBe(true);
  expect(isRegularFolder({ id: 'builtin', name: '', sortOrder: 0, kind: 'people_root' })).toBe(false);
});
