import { useTranslation } from 'react-i18next';
import { useEffect, useState, useMemo } from 'react';
import { Text, ActivityIndicator, StyleSheet } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { useSettingsStore } from '../store/settingsStore';
import { useAuthStore } from '../store/authStore';
import { useTokens, type DesignTokens } from '../theme';
import { createSurfaceRoles } from '../theme/surfaceRoles';
import { GlassButton } from '../components/GlassSurface';

WebBrowser.maybeCompleteAuthSession();

type Provider = { id: string; name: string };
const redirectUrl = 'soulstream://oauth';

export function LoginScreen({ previewProviders }: { previewProviders?: Provider[] } = {}) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeStyles(t), [t]);
  const serverUrl = useSettingsStore((s) => s.serverUrl);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [configLoading, setConfigLoading] = useState(true);
  const [configAttempt, setConfigAttempt] = useState(0);
  const [configFailed, setConfigFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (previewProviders) {
      setProviders(previewProviders);
      setConfigLoading(false);
      return () => { active = false; };
    }
    setConfigLoading(true);
    setConfigFailed(false);
    setProviders([]);
    fetch(`${serverUrl}/api/auth/config`).then(async response => {
      if (!response.ok) throw new Error(translate('auth:authFailed'));
      return response.json();
    }).then(config => { if (active) setProviders(config.oidcProviders ?? []); })
      .catch(cause => { if (active) { setConfigFailed(true); setError(cause instanceof Error ? cause.message : translate('auth:authFailed')); } })
      .finally(() => { if (active) setConfigLoading(false); });
    return () => { active = false; };
  }, [serverUrl, previewProviders, configAttempt]);

  async function handleLogin(provider: Provider) {
    setLoading(true);
    setError(null);
    try {
      const verifier = Crypto.randomUUID().replace(/-/g, '') + Crypto.randomUUID().replace(/-/g, '');
      const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, { encoding: Crypto.CryptoEncoding.BASE64 });
      const challenge = hash.replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '');
      const start = `${serverUrl}/api/auth/oidc/${encodeURIComponent(provider.id)}/start?native_challenge=${encodeURIComponent(challenge)}`;
      const result = await WebBrowser.openAuthSessionAsync(start, redirectUrl);
      if (result.type !== 'success') return;
      const callback = new URL(result.url);
      if (callback.protocol !== 'soulstream:' || callback.hostname !== 'oauth') throw new Error(translate('auth:authFailed'));
      const code = callback.searchParams.get('code');
      if (!code) throw new Error(translate('auth:authFailed'));
      const response = await fetch(`${serverUrl}/api/auth/oidc/native/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, verifier }) });
      if (!response.ok) throw new Error(translate('auth:authFailed'));
      const data = await response.json();
      if (typeof data.token !== 'string' || !data.token) throw new Error(translate('auth:authFailed'));
      useAuthStore.getState().setJwt(data.token);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : translate('auth:authFailed'));
    } finally { setLoading(false); }
  }

  return (
    <SafeAreaView testID="login-safe-area" style={styles.container}>
      <Text style={styles.title}>Soulstream</Text>
      <Text style={styles.subtitle}>{translate('app-shell:login.signInToSoulstream')}</Text>
      {configLoading && <ActivityIndicator />}
      {providers.map(provider => (
        <GlassButton key={provider.id} variant="primary" testID="login-action" surfaceTestID="login-action-surface" style={styles.btn} contentStyle={styles.buttonContent} onPress={() => void handleLogin(provider)} disabled={loading} busy={loading}>
          {({ contentColor }) => loading ? <ActivityIndicator color={contentColor} /> : <Text style={[styles.btnText, { color: contentColor }]}>{translate('auth:signInWithProvider', { provider: provider.name })}</Text>}
        </GlassButton>
      ))}
      {!configLoading && providers.length === 0 && !error && <Text style={styles.error}>{translate('auth:noProviders')}</Text>}
      {error && <Text style={styles.error} accessibilityRole="alert">{error}</Text>}
      {configFailed && <GlassButton variant="primary" style={styles.btn} contentStyle={styles.buttonContent} onPress={() => { setError(null); setConfigAttempt(value => value + 1); }}>
        {({ contentColor }) => <Text style={[styles.btnText, { color: contentColor }]}>{translate('auth:providers.retry')}</Text>}
      </GlassButton>}
    </SafeAreaView>
  );
}

function makeStyles(t: DesignTokens) {
  const c = t.colors;
  const roles = createSurfaceRoles(t);
  return StyleSheet.create({
    container: {
      flex: 1,
      ...roles.canvas.tokenStyle,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: t.foundation.pageInset,
      paddingVertical: t.spacing.xxl,
    },
    title: {
      color: c.textPrimary,
      ...t.foundation.typography.display,
      marginBottom: t.spacing.sm,
    },
    subtitle: {
      color: c.textMuted,
      ...t.foundation.typography.section,
      marginBottom: t.spacing.xxxl,
    },
    btn: {
      minWidth: 240,
    },
    buttonContent: { minHeight: t.foundation.minHeight.primary },
    btnText: {
      color: c.accentText,
      ...t.foundation.typography.cardTitle,
    },
    error: {
      color: c.errorText,
      ...t.foundation.typography.body,
      marginTop: t.spacing.xl,
      textAlign: 'center',
    },
  });
}
