import { createContext, type RefObject } from 'react';
import type { View } from 'react-native';

export type ArrivalSegment = { view: View; fraction: number };

export type ArrivalRefs = {
  cell: RefObject<View | null>;
  segment: RefObject<ArrivalSegment | null>;
};

export const SearchArrivalSegment = createContext<{
  query: string;
  segment: ArrivalRefs['segment'];
} | null>(null);
