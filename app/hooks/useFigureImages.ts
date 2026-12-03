// app/hooks/useFigureImages.ts
// NEW (Step 4): temporary links for a paper's cropped figure images.
//
// Cropped figures live in your PRIVATE Storage bucket, so (like the PDF) they
// can only be shown through temporary "signed" links. This hook asks for all of
// a paper's links in ONE request, when the panel first needs them.

import { useEffect, useState } from 'react';
import { Figure, Table } from '../types/readingDocument';
import { getFigureImageUrls } from '../services/figureStorage';

/**
 * @param items   - the figures and tables (their `crop` paths are what gets signed)
 * @param enabled - only fetch once the panel is actually open
 * @returns an object mapping each crop path to its link (empty until loaded)
 */
export function useFigureImages(
  items: (Figure | Table)[],
  enabled: boolean
): Record<string, string> {
  const [urls, setUrls] = useState<Record<string, string>>({});

  // A single string listing every crop path. Using it as the effect's
  // dependency means: fetch again only when the set of paths changes, not on
  // every render (a new array each render would look "changed" to React).
  const pathsKey = items
    .map((item) => item.crop)
    .filter((p): p is string => Boolean(p)) // keep only real paths (a type guard, as in Step 2)
    .join('|');

  useEffect(() => {
    if (!enabled || pathsKey === '') return;
    let cancelled = false;

    getFigureImageUrls(pathsKey.split('|'))
      .then((result) => {
        if (!cancelled) setUrls(result);
      })
      .catch((err) => console.warn('Could not get figure links:', err));

    return () => {
      cancelled = true;
    };
  }, [pathsKey, enabled]);

  return urls;
}
