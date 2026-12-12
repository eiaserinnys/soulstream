import { useEffect, useState } from 'react';
import { readLruCache, writeLruCache } from './async-storage-adapter';

export function useCachedValue<T>(key: string, scope: string, fresh: T | undefined): T | undefined {
  const owner = `${scope}:${key}`;
  const [cached, setCached] = useState<{ owner: string; value: T }>();
  const missing = fresh === undefined;
  useEffect(() => {
    if (!missing) return;
    let active = true;
    void readLruCache<T>('folder_cards', key).then((value) => {
      if (active && value !== undefined) setCached({ owner, value });
    });
    return () => { active = false; };
  }, [key, owner, missing]);
  useEffect(() => {
    if (fresh !== undefined) writeLruCache('folder_cards', key, fresh);
  }, [key, fresh]);
  return fresh === undefined && cached?.owner === owner ? cached.value : undefined;
}
