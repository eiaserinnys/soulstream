import { useEffect, useState, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import type { Language } from '../../../packages/i18n/src/app';
import { decodeAuthJwt } from '../auth/jwt-payload';
import { useAuthStore } from '../store/authStore';
import { appI18n, applyAccountLanguage, applyLanguage, restoreAccountLanguage } from './appI18n';

export function AppLanguageProvider({ children, previewLanguage }: {
  children: ReactNode;
  previewLanguage?: Language;
}) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (previewLanguage) {
      applyLanguage(previewLanguage);
      setReady(true);
      return;
    }
    let current = true;
    const unsubscribe = useAuthStore.subscribe(({ jwt }, previous) => {
      if (!previous.jwt || previous.jwt === jwt) return;
      const previousEmail = decodeAuthJwt(previous.jwt)?.email;
      if (jwt && previousEmail && previousEmail === decodeAuthJwt(jwt)?.email) return;
      applyAccountLanguage(undefined);
    });
    void restoreAccountLanguage().then(() => { if (current) setReady(true); });
    return () => {
      current = false;
      unsubscribe();
    };
  }, [previewLanguage]);

  return ready ? <I18nextProvider i18n={appI18n}>{children}</I18nextProvider> : null;
}
