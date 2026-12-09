import { createContext, useContext } from 'react';
import type { PersistentSessionHost } from './PersistentSessionContext';

export const PersistentSessionHostContext = createContext<PersistentSessionHost | null>(null);

export function useOptionalPersistentSessionHost() {
  return useContext(PersistentSessionHostContext);
}
