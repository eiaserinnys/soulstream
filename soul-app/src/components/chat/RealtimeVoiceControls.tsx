import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTranslation } from 'react-i18next';
import { translate as appTranslate } from '../../i18n/appI18n';
import type { Translate } from '../../../../packages/i18n/src/app';
import type { ApiClient } from '../../api/client';
import type { RealtimeTranscriptPayload, SessionEvent } from '../../api/types';
import {
  approvalIdFromPayload,
  clearActiveRealtimeVoiceController,
  detectVoiceApprovalDecision,
  findPendingRealtimeApproval,
  setActiveRealtimeVoiceController,
  startRealtimeVoiceSession,
  type RealtimeVoiceController,
} from '../../services/realtimeVoice';
import { createSessionVisualRoles, useTokens, type DesignTokens } from '../../theme';
import { capsuleRadius } from '../../theme/tokens';
import { CompactTouchTarget } from '../CompactTouchTarget';

interface Props {
  api: ApiClient | null;
  sessionId: string | undefined;
  backend?: string | null;
  events: SessionEvent[];
  disabled?: boolean;
  compact?: boolean;
  presentation?: 'default' | 'manuscript';
}

export function RealtimeVoiceControls({
  api,
  sessionId,
  backend,
  events,
  disabled,
  compact = false,
  presentation = 'default',
}: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t), [t]);
  const controllerRef = useRef<RealtimeVoiceController | null>(null);
  const controllerSessionIdRef = useRef<string | null>(null);
  const audioLevelUnsubscribeRef = useRef<(() => void) | null>(null);
  const startGenerationRef = useRef(0);
  const mountedRef = useRef(true);
  const disabledRef = useRef(Boolean(disabled));
  const sessionIdRef = useRef(sessionId);
  disabledRef.current = Boolean(disabled);
  sessionIdRef.current = sessionId;
  const processedVoiceApprovalIdsRef = useRef(new Set<string>());
  const [status, setStatus] = useState<'idle' | 'requesting_microphone' | 'connecting' | 'connected' | 'muted' | 'error' | 'closed'>('idle');
  const [muted, setMuted] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);

  const pendingApproval = useMemo(
    () => findPendingRealtimeApproval(events),
    [events],
  );

  useEffect(() => {
    if (disabled || !api || !sessionId || !pendingApproval || !controllerRef.current) return;
    const approvalId = approvalIdFromPayload(pendingApproval);
    if (!approvalId) return;
    const latestUserTranscript = [...events]
      .reverse()
      .find((event) => {
        if (event.type !== 'realtime_transcript') return false;
        if (processedVoiceApprovalIdsRef.current.has(event.id)) return false;
        const payload = event.data as unknown as RealtimeTranscriptPayload;
        return payload.role === 'user' && payload.final !== false && typeof payload.text === 'string';
      });
    if (!latestUserTranscript) return;
    const transcript = latestUserTranscript.data as unknown as RealtimeTranscriptPayload;
    const decision = detectVoiceApprovalDecision(transcript.text);
    if (!decision) return;
    processedVoiceApprovalIdsRef.current.add(latestUserTranscript.id);
    void api
      .resolveRealtimeToolApproval(sessionId, approvalId, {
        decision,
        source: 'voice',
        callId: pendingApproval.call_id || pendingApproval.callId,
      })
      .then((result) => {
        if (result.dataChannelEvent && controllerRef.current) {
          controllerRef.current.sendDataChannelEvent(result.dataChannelEvent);
        }
      })
      .catch(() => undefined);
  }, [api, disabled, events, pendingApproval, sessionId]);

  const closeRealtimeVoice = useCallback((updateState: boolean) => {
    // pending start도 같은 generation으로 취소한다. resolve가 늦게 도착하면 toggleVoice의
    // generation guard가 controller를 즉시 close하고 global controller로 등록하지 않는다.
    startGenerationRef.current += 1;
    audioLevelUnsubscribeRef.current?.();
    audioLevelUnsubscribeRef.current = null;
    const controller = controllerRef.current;
    const ownerSessionId = controllerSessionIdRef.current;
    if (controller && ownerSessionId) {
      clearActiveRealtimeVoiceController(ownerSessionId, controller);
    }
    controller?.close();
    controllerRef.current = null;
    controllerSessionIdRef.current = null;
    if (updateState && mountedRef.current) {
      setAudioLevel(0);
      setMuted(false);
      setStatus('closed');
    }
  }, []);

  useEffect(() => () => {
    mountedRef.current = false;
  }, []);

  useEffect(() => {
    setAudioLevel(0);
    setMuted(false);
    setStatus('idle');
    return () => closeRealtimeVoice(false);
  }, [closeRealtimeVoice, sessionId]);

  useEffect(() => {
    if (disabled) closeRealtimeVoice(true);
  }, [closeRealtimeVoice, disabled]);

  const isActive = !!controllerRef.current;
  const busy = status === 'requesting_microphone' || status === 'connecting';
  const supportsRealtime = backend === 'codex';
  const voiceDisabled = !api || !sessionId || !supportsRealtime || disabled || busy;

  async function toggleVoice() {
    if (!api || !sessionId || !supportsRealtime || disabled || busy) return;
    if (controllerRef.current) {
      closeRealtimeVoice(true);
      return;
    }
    const startGeneration = ++startGenerationRef.current;
    const startSessionId = sessionId;
    const isCurrentStart = () => (
      mountedRef.current
      && startGenerationRef.current === startGeneration
      && !disabledRef.current
      && sessionIdRef.current === startSessionId
    );
    try {
      setAudioLevel(0);
      const controller = await startRealtimeVoiceSession({
        api,
        sessionId: startSessionId,
        voice: 'alloy',
        onStatus: (next) => {
          if (isCurrentStart()) setStatus(next as typeof status);
        },
      });
      if (!isCurrentStart()) {
        controller.close();
        return;
      }
      controllerRef.current = controller;
      controllerSessionIdRef.current = startSessionId;
      audioLevelUnsubscribeRef.current = controller.subscribeAudioLevel((level) => {
        if (isCurrentStart()) setAudioLevel(level);
      });
      setActiveRealtimeVoiceController(startSessionId, controller);
      setStatus('connected');
    } catch (err) {
      if (!isCurrentStart()) return;
      controllerRef.current = null;
      controllerSessionIdRef.current = null;
      audioLevelUnsubscribeRef.current?.();
      audioLevelUnsubscribeRef.current = null;
      setAudioLevel(0);
      Alert.alert(translate('app-chat:voice.startFailed'), formatRealtimeStartError(err));
      setStatus('error');
    }
  }

  function toggleMute() {
    if (disabledRef.current || !controllerRef.current) return;
    const next = !muted;
    controllerRef.current.mute(next);
    setMuted(next);
    setStatus(next ? 'muted' : 'connected');
  }

  function interrupt() {
    if (disabledRef.current) return;
    controllerRef.current?.interrupt();
  }

  const toggleContent = (
    <>
      {busy ? (
        <ActivityIndicator size="small" color={presentation === 'manuscript' ? t.colors.textPrimary : t.colors.accentText} />
      ) : (
        <Ionicons
          name={presentation === 'manuscript' ? (isActive ? 'stop-outline' : 'mic-outline') : (isActive ? 'stop' : 'mic')}
          size={t.iconSize.standard}
          color={presentation === 'manuscript'
            ? (voiceDisabled ? t.colors.textMuted : t.colors.textPrimary)
            : (isActive ? t.colors.accentText : t.colors.textSecondary)}
        />
      )}
      {compact && isActive && presentation !== 'manuscript' ? (
        <RealtimeVoiceWaveform level={audioLevel} styles={styles} />
      ) : null}
    </>
  );

  if (compact) {
    return (
      <View style={[styles.container, styles.compactContainer]}>
        <CompactTouchTarget
          testID="realtime-voice-toggle"
          surfaceTestID="realtime-voice-toggle-visual"
          accessibilityRole="button"
          accessibilityLabel={
            translate(supportsRealtime
              ? (isActive ? 'app-chat:voice.end' : 'app-chat:voice.start')
              : 'app-chat:voice.unsupported')
          }
          accessibilityState={{ disabled: voiceDisabled }}
          onPress={toggleVoice}
          disabled={voiceDisabled}
          surfaceStyle={[
            presentation === 'manuscript' ? styles.manuscriptCompactIconButton : styles.compactIconButton,
            presentation !== 'manuscript' && isActive && styles.activeButton,
            voiceDisabled && styles.disabledButton,
          ]}
        >
          {toggleContent}
        </CompactTouchTarget>
      </View>
    );
  }

  const toggleButton = (
    <TouchableOpacity
      testID="realtime-voice-toggle"
      accessibilityLabel={
        translate(supportsRealtime
          ? (isActive ? 'app-chat:voice.end' : 'app-chat:voice.start')
          : 'app-chat:voice.unsupported')
      }
      onPress={toggleVoice}
      disabled={voiceDisabled}
      style={[
        styles.iconButton,
        isActive && styles.activeButton,
        voiceDisabled && styles.disabledButton,
      ]}
    >
      {toggleContent}
    </TouchableOpacity>
  );

  return (
    <View style={styles.container}>
      {toggleButton}
      {isActive ? (
        <>
          <TouchableOpacity
            accessibilityLabel={translate(muted ? 'app-chat:voice.unmute' : 'app-chat:voice.mute')}
            onPress={toggleMute}
            style={styles.iconButton}
          >
            <Ionicons
              name={muted ? 'mic-off' : 'volume-medium'}
              size={t.iconSize.standard}
              color={t.colors.textSecondary}
            />
          </TouchableOpacity>
          <TouchableOpacity
            accessibilityLabel={translate('app-chat:voice.interrupt')}
            onPress={interrupt}
            style={styles.iconButton}
          >
            <Ionicons name="pause" size={t.iconSize.standard} color={t.colors.textSecondary} />
          </TouchableOpacity>
        </>
      ) : null}
      <Text style={styles.statusText} numberOfLines={1}>
        {statusLabel(status, translate)}
      </Text>
    </View>
  );
}

function statusLabel(status: string, translate: Translate): string {
  switch (status) {
    case 'requesting_microphone':
      return translate('app-chat:voice.status.permission');
    case 'connecting':
      return translate('app-chat:voice.status.connecting');
    case 'connected':
      return translate('app-chat:voice.status.connected');
    case 'muted':
      return translate('app-chat:voice.status.muted');
    case 'error':
      return translate('ui:common.error');
    case 'closed':
    case 'idle':
    default:
      return '';
  }
}

export function formatRealtimeStartError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error || appTranslate('ui:chat.unknownError'));
  const status = raw.match(/HTTP\s+(\d+)/)?.[1];
  const detail = extractResponseDetail(raw);
  const source = status ? `server ${status}` : 'client';
  return appTranslate('app-chat:voice.startFailedDetail', { source, detail });
}

function extractResponseDetail(raw: string): string {
  const delimiterIndex = raw.indexOf('—');
  const snippet = delimiterIndex >= 0 ? raw.slice(delimiterIndex + 1).trim() : raw;
  try {
    const parsed = JSON.parse(snippet) as { detail?: unknown };
    if (parsed.detail !== undefined) {
      return typeof parsed.detail === 'string' ? parsed.detail : JSON.stringify(parsed.detail);
    }
  } catch {
    // Non-JSON errors are still useful as-is.
  }
  return snippet || raw;
}

function RealtimeVoiceWaveform({
  level,
  styles,
}: {
  level: number;
  styles: ReturnType<typeof makeStyles>;
}) {
  return (
    <View pointerEvents="none" testID="realtime-voice-waveform" style={styles.waveform}>
      {waveformBarHeights(level).map((height, index) => (
        <View
          key={`${index}-${height}`}
          style={[styles.waveformBar, { height }]}
        />
      ))}
    </View>
  );
}

export function waveformBarHeights(level: number): number[] {
  const clamped = Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  return [0.35, 0.65, 1, 0.65, 0.35].map((factor) => 4 + Math.round(clamped * factor * 10));
}

function makeStyles(t: DesignTokens) {
  const composer = createSessionVisualRoles(t).chat.composer;
  return StyleSheet.create({
    container: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: t.spacing.sm,
      minHeight: t.foundation.hitTarget,
    },
    iconButton: {
      width: t.foundation.hitTarget,
      height: t.foundation.hitTarget,
      borderRadius: capsuleRadius(t.foundation.hitTarget),
      backgroundColor: t.colors.surface,
      borderWidth: 1,
      borderColor: t.colors.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    compactContainer: {
      gap: 0,
    },
    compactIconButton: {
      width: 40,
      height: 40,
      borderRadius: capsuleRadius(t.foundation.iconFrame.standard),
      backgroundColor: t.colors.surface,
      borderWidth: 1,
      borderColor: t.colors.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    manuscriptCompactIconButton: {
      width: composer.controlVisualSize,
      height: composer.controlVisualSize,
      borderRadius: capsuleRadius(composer.controlVisualSize),
      backgroundColor: 'transparent',
      justifyContent: 'center',
      alignItems: 'center',
    },
    activeButton: {
      backgroundColor: t.colors.accent,
      borderColor: t.colors.accent,
    },
    disabledButton: {
      opacity: 0.45,
    },
    statusText: {
      width: 42,
      fontSize: t.chatFontSize.meta,
      color: t.colors.textMuted,
    },
    waveform: {
      position: 'absolute',
      left: 9,
      right: 9,
      bottom: 5,
      height: 14,
      flexDirection: 'row',
      alignItems: 'flex-end',
      justifyContent: 'space-between',
    },
    waveformBar: {
      width: 2,
      borderRadius: t.radius.capsule,
      backgroundColor: t.colors.accentText,
      opacity: 0.9,
    },
  });
}
