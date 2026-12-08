import { useEffect, useState } from 'react';
import { learnUsualLinks, type UsualLinks } from '../lib/usualLinks';
import { normalizeName } from '../lib/aliases';
import type { Direction } from '../types';

const DEBOUNCE_MS = 350;

/**
 * The usual Staff/Vehicle/Institution for the typed description (see lib/usualLinks.ts),
 * looked up shortly after typing stops. `key` identifies which description the answer is for,
 * so a stale answer is never applied to different text.
 */
export function useUsualLinks(description: string, direction: Direction, enabled = true): { key: string; links: UsualLinks } | null {
  const [result, setResult] = useState<{ key: string; links: UsualLinks } | null>(null);
  const key = `${direction}|${normalizeName(description)}`;

  useEffect(() => {
    if (!enabled || normalizeName(description).length < 2) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      learnUsualLinks(description, direction)
        .then((links) => {
          if (!cancelled) setResult({ key, links });
        })
        .catch(() => {
          /* learning is a convenience; never block typing */
        });
    }, DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [description, direction, enabled, key]);

  return result && result.key === key ? result : null;
}
