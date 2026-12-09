import { Platform, type TextStyle } from 'react-native';

/** 식별자 값은 낱말 가운데서도 줄을 넘긴다. 웹에서만 필요하다. */
export const anywhere: TextStyle | undefined = Platform.OS === 'web' ? ({ overflowWrap: 'anywhere' } as TextStyle) : undefined;
