// src/hooks/useManageCollections.ts

import { useState, useEffect, useCallback, useMemo } from 'react';

// --- TYPE IMPORTS ---
import { Collection } from '../types/collection';
import { Paper } from '../types/paper';

// --- DATABASE SERVICE IMPORTS ---
import {
  getAllCollections,
  saveCollection,
  deleteCollectionFromDB,
} from '@/app/services/collectionRepository';

/**
 * CUSTOM HOOK: useManageCollections
 *
 * Manages nested folder hierarchies (parent-child collections), breadcrumb trails,
 * collection CRUD operations, and recursive paper filtering across sub-folders.
 */
export function useManageCollections(allPapers: Paper[] = []) {
  // ==========================================================================
  // 1. REACTIVE STATE
  // ==========================================================================
  const [collections, setCollections] = useState<Collection[]>([]);

  // Active selected folder in the UI (null = "All Papers" root view)
  const [activeCollectionId, setActiveCollectionId] = useState<string | null>(
    null
  );

  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  // ==========================================================================
  // 2. INITIAL DATA HYDRATION
  // Fetch stored collections from the database when hook initializes.
  // ==========================================================================
  useEffect(() => {
    async function loadCollections(): Promise<void> {
      try {
        setIsLoading(true);
        setError(null);

        const storedCollections = await getAllCollections();
        setCollections(storedCollections);
      } catch (err) {
        console.error('Failed to load collections:', err);
        setError('Unable to retrieve collections.');
      } finally {
        setIsLoading(false);
      }
    }

    loadCollections();
  }, []);

  // ==========================================================================
  // 3. TREE HELPER FUNCTIONS & DERIVED STATE
  // ==========================================================================

  /**
   * RECURSIVE DESCENDANT FINDER
   * Given a collection ID, returns that collection's ID PLUS all child/grandchild IDs nested inside it.
   * This is crucial so that clicking a parent folder shows papers from all its sub-folders!
   */
  const getCollectionAndDescendantIds = useCallback(
    (targetId: string): string[] => {
      const ids: string[] = [targetId];

      function collectChildren(parentId: string | null) {
        const directChildren = collections.filter(
          (c) => c.parentId === parentId
        );
        for (const child of directChildren) {
          ids.push(child.id);
          collectChildren(child.id); // Recursive step down the folder tree
        }
      }

      collectChildren(targetId);
      return ids;
    },
    [collections]
  );

  /**
   * DIRECT CHILD FILTER
   * Retrieves only immediate sub-folders for a given parent collection.
   */
  const getChildCollections = useCallback(
    (parentId: string | null = null): Collection[] => {
      return collections.filter((c) => (c.parentId ?? null) === parentId);
    },
    [collections]
  );

  /**
   * BREADCRUMB TRAIL GENERATOR
   * Walks UP the parentId chain to construct an ordered path (e.g. Root > Immunology > T-Cells).
   */
  const breadcrumbs = useMemo<Collection[]>(() => {
    if (!activeCollectionId) return [];

    const path: Collection[] = [];
    let currentId: string | null | undefined = activeCollectionId;

    // Safety limit prevents infinite loops if circular dependencies accidentally occur
    let safetyGuard = 0;
    while (currentId && safetyGuard < 50) {
      const found = collections.find((c) => c.id === currentId);
      if (!found) break;

      path.unshift(found); // Prepend to build array from Root -> Child
      currentId = found.parentId;
      safetyGuard++;
    }

    return path;
  }, [collections, activeCollectionId]);

  /**
   * DIRECT PAPER COUNTS
   * Maps each collectionId to the count of papers assigned directly to it.
   */
  const paperCounts = useMemo<Record<string, number>>(() => {
    const counts: Record<string, number> = {};

    for (const paper of allPapers) {
      if (paper.collectionId) {
        counts[paper.collectionId] = (counts[paper.collectionId] || 0) + 1;
      }
    }

    return counts;
  }, [allPapers]);

  // ==========================================================================
  // 4. ACTION HANDLERS (CREATE, UPDATE, DELETE)
  // ==========================================================================

  /**
   * CREATE COLLECTION
   * Creates a top-level collection or a sub-collection nested inside `parentId`.
   *
   * @param name - Display name for the folder
   * @param parentId - Optional ID of the parent collection
   * @param color - Optional colour label (one of styles/collectionColors.ts)
   */
  const createCollection = useCallback(
    async (
      name: string,
      parentId: string | null = null,
      color?: string
    ): Promise<Collection> => {
      const trimmedName = name.trim();
      if (!trimmedName) throw new Error('Collection name cannot be empty.');

      const newCollection: Collection = {
        id: `col_${crypto.randomUUID()}`,
        name: trimmedName,
        parentId: parentId,
        // CHANGED: was `color || '#6366F1'`. Colour is now a label the user chooses,
        // so a new collection starts with none (undefined → null in the database).
        color,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };

      try {
        // Step A: Save to the database
        await saveCollection(newCollection);

        // Step B: Update state immutably
        setCollections((prev) => [...prev, newCollection]);

        return newCollection;
      } catch (err) {
        console.error('Failed to create collection:', err);
        setError('Failed to create folder.');
        throw err;
      }
    },
    []
  );

  /**
   * UPDATE / RE-PARENT COLLECTION
   * Renames a folder, changes its color, or moves it to a new parent folder.
   */
  const updateCollection = useCallback(
    async (
      collectionId: string,
      updates: Partial<Pick<Collection, 'name' | 'parentId' | 'color'>>
    ): Promise<void> => {
      const target = collections.find((c) => c.id === collectionId);
      if (!target) return;

      // CHANGED: block moving a folder into itself OR into any of its own sub-folders.
      // Either would create a loop (A inside B inside A) that has no top level.
      // getCollectionAndDescendantIds(id) = [id, ...every folder below it].
      if (
        updates.parentId &&
        getCollectionAndDescendantIds(collectionId).includes(updates.parentId)
      ) {
        throw new Error('A collection cannot be moved inside itself.');
      }

      const updatedCollection: Collection = {
        ...target,
        ...updates,
        updatedAt: Date.now(),
      };

      try {
        await saveCollection(updatedCollection);

        setCollections((prev) =>
          prev.map((c) => (c.id === collectionId ? updatedCollection : c))
        );
      } catch (err) {
        console.error('Failed to update collection:', err);
        setError('Failed to update collection.');
        throw err;
      }
    },
    [collections, getCollectionAndDescendantIds]
  );

  /**
   * CASCADE DELETE COLLECTION
   * Deletes a folder and safely handles nested child folders (re-parenting children to root).
   */
  const deleteCollection = useCallback(
    async (collectionId: string): Promise<void> => {
      try {
        setError(null);

        // Find all direct children of the collection being deleted
        const directChildren = collections.filter(
          (c) => c.parentId === collectionId
        );

        // Re-parent children to root (null) so they aren't lost
        for (const child of directChildren) {
          const reParented = {
            ...child,
            parentId: null,
            updatedAt: Date.now(),
          };
          await saveCollection(reParented);
        }

        // Delete target collection from the database
        await deleteCollectionFromDB(collectionId);

        // Update local React state: remove target and update re-parented children
        setCollections((prev) =>
          prev
            .filter((c) => c.id !== collectionId)
            .map((c) =>
              c.parentId === collectionId ? { ...c, parentId: null } : c
            )
        );

        // Reset active selection if active collection was deleted
        if (activeCollectionId === collectionId) {
          setActiveCollectionId(null);
        }
      } catch (err) {
        console.error('Failed to delete collection:', err);
        setError('Failed to delete collection.');
        throw err;
      }
    },
    [collections, activeCollectionId]
  );

  // ==========================================================================
  // 5. EXPOSED PUBLIC API
  // ==========================================================================
  return {
    // State
    collections,
    activeCollectionId,
    breadcrumbs,
    paperCounts,
    isLoading,
    error,

    // Setters
    setActiveCollectionId,

    // Tree Helpers
    getChildCollections,
    getCollectionAndDescendantIds,

    // Operations
    createCollection,
    updateCollection,
    deleteCollection,
  };
}
