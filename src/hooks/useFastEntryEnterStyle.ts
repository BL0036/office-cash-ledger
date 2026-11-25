import { useSyncExternalStore } from 'react';
import {
  getFastEntryEnterStyle,
  subscribeFastEntryEnterStyle,
  type FastEntryEnterStyle,
} from '../lib/fastEntryStyle';

/** The Fast Entry Enter-key style for this device; re-renders when Settings changes it. */
export function useFastEntryEnterStyle(): FastEntryEnterStyle {
  return useSyncExternalStore(subscribeFastEntryEnterStyle, getFastEntryEnterStyle, () => 'step' as const);
}
