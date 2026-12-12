import { useTranslation } from 'react-i18next';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Text, TextInput, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import type { ClaudeAuthLoginFlow } from '../../../../packages/wire-schema/generated/typescript/index';
import { useTokens } from '../../theme';
import { makeClaudePoolStyles } from './claudeAccountPoolStyles';
import { GlassButton } from '../GlassSurface';

type Props = {
  flow: ClaudeAuthLoginFlow;
  code: string;
  error: string | null;
  starting: boolean;
  submitting: boolean;
  cancelling: boolean;
  existingAccountCount: number;
  accountEmail: string | null;
  onOpenAuth(): void;
  onCodeChange(value: string): void;
  onSubmit(): void;
  onCancel(): void;
  onRestart(): void;
};

export function ClaudeAccountLoginFlowPanel({ flow, code, error, starting, submitting, cancelling,
  existingAccountCount, accountEmail, onOpenAuth, onCodeChange, onSubmit, onCancel, onRestart }: Props) {
  const { t: translate } = useTranslation();
  const t = useTokens();
  const styles = useMemo(() => makeClaudePoolStyles(t), [t]);
  const [codeFocused, setCodeFocused] = useState(false);
  const failed = flow.state === 'failed';
  const verifying = flow.state === 'code_submitted' || flow.state === 'verifying';
  const title = flow.account_id ? accountEmail ? translate('app-settings:claudeAccountLoginFlowPanel.signInAgainValue1', { value1: accountEmail }) : translate('accounts:common.relogin') : translate('accounts:claude.newAccount');
  const laterAccount = !flow.account_id && existingAccountCount > 0;
  return <View testID="claude-login-flow" style={styles.loginBlock}>
    <View style={styles.loginHeaderRow}>
      <Text style={styles.poolTitle}>{title}</Text>
      <Text style={[styles.statusBadge, failed && styles.dangerBadge]}>{failed ? translate('ui:common.error') : verifying ? translate('accounts:common.checking') : flow.state === 'done' ? translate('accounts:login.connectionComplete') : translate('app-settings:claudeAccountLoginFlowPanel.signInRequired')}</Text>
    </View>
    {error ? <Text accessibilityRole="alert" style={styles.errorText}>{error}</Text> : null}
    {laterAccount ? <>
      <Text style={styles.statusBadge}>{translate('app-settings:claudeAccountLoginFlowPanel.additionalAccounts')}</Text>
      <Text style={styles.loginNotice}>{translate('accounts:claude.otherAccountBrowser')}</Text>
    </> : null}
    {flow.state === 'requested' || verifying ? <>
      <View style={styles.progressRow}>
        <ActivityIndicator size="small" color={t.colors.accent} />
        <Text style={styles.metaText}>{verifying ? translate('accounts:claude.verifyingAccount') : translate('app-settings:claudeAccountLoginFlowPanel.preparingTheSignInLink')}</Text>
      </View>
      {!verifying ? <GlassButton testID="claude-login-cancel" accessibilityLabel={translate('app-settings:claudeAccountLoginFlowPanel.cancelSignIn')} onPress={onCancel} busy={cancelling}>
        <Text style={styles.secondaryButtonText}>{cancelling ? translate('app-settings:claudeAccountLoginFlowPanel.canceling') : translate('ui:common.cancel')}</Text>
      </GlassButton> : null}
    </> : null}
    {flow.state === 'url_ready' || failed ? <>
      <View style={styles.authActions}>
        <GlassButton testID="claude-login-open-auth" accessibilityLabel={failed ? translate('accounts:login.newLink') : translate('accounts:login.openVerification')} onPress={failed ? onRestart : onOpenAuth} disabled={!failed && !flow.auth_url} busy={starting} style={styles.flexButton}>
          <Ionicons name={failed ? 'refresh' : 'open-outline'} size={t.iconSize.compact} color={t.colors.accent} />
          <Text style={styles.accentButtonText}>{failed ? translate('accounts:login.newLink') : translate('accounts:login.openVerification')}</Text>
        </GlassButton>
        <GlassButton testID="claude-login-cancel" accessibilityLabel={translate('app-settings:claudeAccountLoginFlowPanel.cancelSignIn')} onPress={onCancel} busy={cancelling}>
          <Text style={styles.secondaryButtonText}>{translate('ui:common.cancel')}</Text>
        </GlassButton>
      </View>
      <TextInput testID="claude-login-code" accessibilityLabel={translate('app-settings:claudeAccountLoginFlowPanel.verificationCode')} value={code} onChangeText={onCodeChange}
        placeholder={failed ? translate('app-settings:claudeAccountLoginFlowPanel.pasteTheNewVerificationCodeCodeState') : translate('accounts:claude.verificationPlaceholder')} placeholderTextColor={t.colors.textMuted}
        onFocus={() => setCodeFocused(true)} onBlur={() => setCodeFocused(false)}
        style={[styles.codeInput, codeFocused && { borderColor: t.colors.accent, backgroundColor: t.colors.accentTint }]}
        autoCapitalize="none" autoCorrect={false} />
      <GlassButton testID="claude-login-submit" accessibilityLabel={translate('app-settings:claudeAccountLoginFlowPanel.verifyCode')} onPress={onSubmit}
        disabled={!code.trim()} busy={submitting || verifying} variant="primary">
        {({ contentColor }) => submitting ? <ActivityIndicator size="small" color={contentColor} /> : <Text style={[styles.primaryButtonText, { color: contentColor }]}>{failed ? translate('accounts:common.checkAgain') : translate('ui:common.confirm')}</Text>}
      </GlassButton>
    </> : null}
    {flow.state === 'code_submitted' || flow.state === 'verifying' ? <GlassButton testID="claude-login-cancel" accessibilityLabel={translate('app-settings:claudeAccountLoginFlowPanel.cancelSignIn')} onPress={onCancel} busy={cancelling || submitting}>
      <Text style={styles.secondaryButtonText}>{cancelling ? translate('app-settings:claudeAccountLoginFlowPanel.canceling') : translate('ui:common.cancel')}</Text>
    </GlassButton> : null}
  </View>;
}
