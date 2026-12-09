import { Platform, type TextStyle } from 'react-native';

export const anywhere: TextStyle | undefined = Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as TextStyle) : undefined;
