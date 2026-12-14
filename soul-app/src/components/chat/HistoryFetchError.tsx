import { useTranslation } from 'react-i18next';
import { View, Text, TouchableOpacity } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTokens } from '../../theme';
import { DisplayText } from '../chat-ui/DisplayText';
import { makeHistoryFetchErrorStyles } from './HistoryFetchError.styles';

interface Props {
  /** 사용자 수동 재시도 트리거 — 훅의 retryFromError를 그대로 연결. */
  onRetry: () => void;
  /** 같은 자리에서 다른 안내를 보일 때 바꾼다. */
  message?: string;
  /** 표면 구분용 식별자. 앵커 창의 새 쪽 실패 행을 화면 검수에서 찾는다. */
  testID?: string;
}

export function HistoryFetchError({ onRetry, message, testID }: Props) {
  const t = useTokens();
  const { t: translate } = useTranslation();
  const styles = makeHistoryFetchErrorStyles(t);
  return (
    <View testID={testID} style={styles.container}>
      {/* colors.textSecondary 사용 — 조용한 에러 표현. colors.error(빨강 강조)는
          시각적 마찰을 키워 채팅 흐름을 가로막으므로 회피. 사용자가 *액션을 취할
          수 있는 상태*임을 명시하는 것이 목적이지 *경고*가 아님 (ux-principles §1). */}
      <Ionicons
        name="alert-circle-outline"
        color={t.colors.textSecondary}
        size={t.iconSize.prominent}
      />
      <DisplayText style={styles.message}>{message ?? translate('app-chat:history.fetchFailed')}</DisplayText>
      <TouchableOpacity testID="history-fetch-error-retry" onPress={onRetry} style={styles.retryBtn}>
        <Text style={styles.retryText}>{translate('sessions:retry')}</Text>
      </TouchableOpacity>
    </View>
  );
}
