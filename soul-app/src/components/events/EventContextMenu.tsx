import React, { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { translate } from '../../i18n/appI18n';
import {
  ActionSheetIOS,
  Alert,
  findNodeHandle,
  Platform,
  Pressable,
  type ActionSheetIOSOptions,
  type View,
} from 'react-native';
import * as Clipboard from 'expo-clipboard';
import type { SessionEvent } from '../../api/types';
import { useTokens } from '../../theme';
import {
  buildEventAddress,
  extractEventCopyText,
} from './eventActions';
import {
  createMessageSelectionModel,
  type MessageSelectionModel,
} from './message-selection-model';

export interface EventMenuAction {
  text: string;
  run: () => void | Promise<void>;
}

interface Props {
  sessionId: string;
  event: SessionEvent;
  resultEvent?: SessionEvent;
  children: React.ReactNode;
  onSelectText?: (model: MessageSelectionModel) => void;
  selectionActive?: boolean;
  getMessageText?: () => string;
}

function reportCopyFailure(e: any) {
  Alert.alert(translate('app-chat:eventMenu.copyFailed'), e?.message ?? translate('ui:chat.unknownError'));
}

function hasStableEventAddress(event: SessionEvent): boolean {
  return (event.data as Record<string, unknown> | undefined)?._live_only !== true;
}

export function createEventMenuActions(
  sessionId: string,
  event: SessionEvent,
  resultEvent?: SessionEvent,
  onSelectText?: (model: MessageSelectionModel) => void,
  getMessageText?: () => string,
): EventMenuAction[] {
  const actions: EventMenuAction[] = [
    {
      text: translate('app-chat:eventMenu.copyContent'),
      run: async () => {
        const text = getMessageText ? getMessageText() : extractEventCopyText(event, resultEvent);
        if (!text.trim()) return;
        await Clipboard.setStringAsync(text);
      },
    },
  ];

  const selectionModel = createMessageSelectionModel(event, getMessageText?.());
  if (selectionModel && onSelectText) {
    actions.push({
      text: translate('app-chat:eventMenu.select'),
      run: () => {
        const current = createMessageSelectionModel(event, getMessageText?.());
        if (current) onSelectText(current);
      },
    });
  }

  if (hasStableEventAddress(event)) {
    actions.push({
      text: translate('app-chat:eventMenu.copyLink'),
      run: async () => {
        await Clipboard.setStringAsync(buildEventAddress(sessionId, event.id));
      },
    });
  }

  return actions;
}

export function createEventActionSheetOptions(
  actions: readonly EventMenuAction[],
  anchor: number | null,
): ActionSheetIOSOptions {
  const options = [...actions.map((action) => action.text), translate('cards:cancel')];
  return {
    options,
    cancelButtonIndex: options.length - 1,
    title: translate('ui:chat.message'),
    ...(anchor === null ? {} : { anchor }),
  };
}

export function EventContextMenu({
  sessionId,
  event,
  resultEvent,
  children,
  onSelectText,
  selectionActive = false,
  getMessageText,
}: Props) {
  useTranslation();
  const t = useTokens();
  const anchorRef = useRef<View>(null);
  const actions = createEventMenuActions(
    sessionId,
    event,
    resultEvent,
    onSelectText,
    getMessageText,
  );

  const runAction = (idx: number) => {
    const action = actions[idx];
    if (!action) return;
    try {
      Promise.resolve(action.run()).catch(reportCopyFailure);
    } catch (error) {
      reportCopyFailure(error);
    }
  };

  const openMenu = () => {
    if (Platform.OS !== 'ios' || selectionActive) return;
    const anchor = findNodeHandle(anchorRef.current);
    ActionSheetIOS.showActionSheetWithOptions(
      createEventActionSheetOptions(actions, anchor),
      runAction,
    );
  };

  return (
    <Pressable
      ref={anchorRef}
      testID="event-context-menu-anchor"
      collapsable={false}
      style={{ minWidth: t.foundation.hitTarget, minHeight: t.foundation.hitTarget }}
      onLongPress={selectionActive ? undefined : openMenu}
      delayLongPress={450}
    >
      {children}
    </Pressable>
  );
}
