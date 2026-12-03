// app/services/collectionTree.ts
// NEW: small helpers for walking the collection tree.
// flattenCollections used to live inside PaperList.tsx; the sidebar's
// "Move to…" menu needs it too, so it now lives here and both import it.

import { Collection } from '@/app/types/collection';

// Turns the nested collections into one flat, ordered list with an indent depth,
// e.g. Immunology (0), T-Cells (1), B-Cells (1), Genetics (0).
export function flattenCollections(
  collections: Collection[],
  parentId: string | null = null,
  depth = 0
): { collection: Collection; depth: number }[] {
  return collections
    .filter((c) => (c.parentId ?? null) === parentId)
    .flatMap((c) => [
      { collection: c, depth },
      ...flattenCollections(collections, c.id, depth + 1),
    ]);
}

// Returns the ids of every collection inside `id` (children, grandchildren, ...),
// NOT including `id` itself. Used to stop a folder being moved into its own sub-folder,
// which would make a loop with no top.
export function getDescendantIds(collections: Collection[], id: string): string[] {
  const children = collections.filter((c) => c.parentId === id);
  return children.flatMap((child) => [
    child.id,
    ...getDescendantIds(collections, child.id),
  ]);
}
