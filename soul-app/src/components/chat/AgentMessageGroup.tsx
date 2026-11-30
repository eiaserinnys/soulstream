import { useTranslation } from 'react-i18next';
import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { CollapsibleCaptionTrigger } from './CollapsibleCaption';

interface Props {
  count: number;
  children: ReactNode;
}

export function AgentMessageGroup({ count, children }: Props) {
  const { t: translate } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const title = translate('ui:chat.otherSessionMessages', { total: count });

  return (
    <View testID="agent-message-group">
      <CollapsibleCaptionTrigger
        title={title}
        expanded={expanded}
        onToggle={() => setExpanded((current) => !current)}
        align="start"
        alignmentInset="content"
      />
      {expanded ? <View>{children}</View> : null}
    </View>
  );
}
