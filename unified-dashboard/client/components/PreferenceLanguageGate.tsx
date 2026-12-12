import { useEffect, type ReactNode } from "react";
import { peekBootstrapSection, useAuth } from "@seosoyoung/soul-ui";
import { fetchUserPreferences, normalizeUserPreferences } from "@seosoyoung/soul-ui/lib/user-preferences";
import type { createI18n } from "@soulstream/i18n";

export function PreferenceLanguageGate({ children, i18n }: { children: ReactNode; i18n: ReturnType<typeof createI18n> }) {
  const { user } = useAuth();
  const email = user?.email ?? null;

  useEffect(() => {
    if (!email) return;
    let cancelled = false;
    void readPreferences(email).then(({ language }) => {
      if (!cancelled && language) void i18n.changeLanguage(language);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [email, i18n]);

  return <>{children}</>;
}

async function readPreferences(email: string) {
  const boot = peekBootstrapSection("preferences") as { email?: string; preferences?: unknown } | null;
  if (boot?.email?.toLowerCase() === email.toLowerCase()) return normalizeUserPreferences(boot.preferences);
  return (await fetchUserPreferences()).preferences;
}
