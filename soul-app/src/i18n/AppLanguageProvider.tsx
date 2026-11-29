import { useEffect, useState, type ReactNode } from 'react';
import { I18nextProvider } from 'react-i18next';
import type { Language } from '../../../packages/i18n/src/app';
import { appI18n, applyLanguage, restoreAccountLanguage } from './appI18n';

export function AppLanguageProvider({ children, previewLanguage }: {
  children: ReactNode;
  previewLanguage?: Language;
}) {
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let current = true;
    if (previewLanguage) {
      applyLanguage(previewLanguage);
      setReady(true);
    } else {
      void restoreAccountLanguage().then(() => { if (current) setReady(true); });
    }
    return () => { current = false; };
  }, [previewLanguage]);

  return ready ? <I18nextProvider i18n={appI18n}>{children}</I18nextProvider> : null;
}
