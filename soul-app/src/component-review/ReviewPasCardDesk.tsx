import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useState } from 'react';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { cardUnreadKey } from '../hooks/useCardUnread';
import { useAuthStore } from '../store/authStore';
import { useSettingsStore } from '../store/settingsStore';
import { ReviewPersistentFullscreen } from './ReviewPersistentFullscreen';

export function ReviewPasCardDesk() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const email = decodeAuthJwt(useAuthStore.getState().jwt)?.email;
    const server = useSettingsStore.getState().serverUrl;
    if (!email || !server) { setReady(true); return; }
    void AsyncStorage.setItem(cardUnreadKey(server, email), JSON.stringify({ baseline: new Date(Date.now() - 3600000).toISOString(), seen: {} }))
      .finally(() => setReady(true));
  }, []);
  return ready ? <ReviewPersistentFullscreen /> : null;
}
