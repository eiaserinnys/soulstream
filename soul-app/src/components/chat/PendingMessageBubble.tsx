import { useMemo } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import type { PendingOptimisticEvent } from '../../store/chatStore';
import { useTokens, type DesignTokens } from '../../theme';
import type { ChatMessageSession } from '../events/EventRenderer';
import { UserMessage } from '../events/UserMessage';

const LIST_STYLE = { flexGrow: 0, maxHeight: '40%' } as const;

interface Props {
  event: PendingOptimisticEvent;
  session: ChatMessageSession | undefined;
  presentation: 'default' | 'manuscript';
  onRetry(eventId: string): void;
  onRestore(eventId: string): void;
  onRemove(eventId: string): void;
}

export function FailedMessageList({ messages, ...props }: Omit<Props, 'event'> & { messages: PendingOptimisticEvent[] }) {
  if (messages.length === 0) return null;
  return (
    <ScrollView style={LIST_STYLE} keyboardShouldPersistTaps="handled">
      {messages.map((message) => <PendingMessageBubble key={message.id} event={message} {...props} />)}
    </ScrollView>
  );
}

function PendingMessageBubble({ event, session, presentation, onRetry, onRestore, onRemove }: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = useMemo(() => makeStyles(t), [t]);
  return (
    <View testID={`failed-message-${event.id}`}>
      <UserMessage
        event={event}
        session={session}
        variant={event.type === 'intervention_sent' ? 'intervention' : 'normal'}
        presentation={presentation}
        pendingStatus="failed"
        failureReason={event.failureReason}
        onRetry={() => onRetry(event.id)}
        onRestore={() => onRestore(event.id)}
      />
      <View style={[styles.actions, presentation === 'default' && styles.besideAvatar]}>
        <Pressable
          testID="pending-message-remove"
          accessibilityRole="button"
          accessibilityLabel={translate('ui:common.delete')}
          style={styles.action}
          onPress={() => onRemove(event.id)}
        >
          <Text style={styles.actionText}>{translate('ui:common.delete')}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function makeStyles(t: DesignTokens) {
  return StyleSheet.create({
    actions: { flexDirection: 'row', justifyContent: 'flex-end' },
    besideAvatar: { paddingRight: t.spacing.md + t.avatarSize.message + t.spacing.sm },
    action: { minHeight: t.hitTarget.min, justifyContent: 'center', paddingHorizontal: t.spacing.sm },
    actionText: { color: t.colors.errorText, fontSize: t.chatFontSize.meta, fontWeight: '600' },
  });
}
