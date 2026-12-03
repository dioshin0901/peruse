import { Collection } from '../types/collection';
import { supabase } from './supabaseClient';

// The table name, written once so a typo can't sneak in elsewhere.
const COLLECTIONS_TABLE = 'collections';

/**
 * The shape of one row as Postgres stores it (snake_case column names).
 * "| null" because Postgres uses null for "empty", where TypeScript
 * optional fields use undefined.
 * We don't include user_id: Supabase fills it in automatically
 * (the "default auth.uid()" in the schema), and RLS checks it for us.
 */
interface CollectionRow {
  id: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  color: string | null;
  created_at: number;
  updated_at: number;
}

// ---------- Translators between the two naming styles ----------

// Database row → the Collection object the rest of the app uses.
// "?? undefined" turns a database null into TypeScript's undefined.
function rowToCollection(row: CollectionRow): Collection {
  return {
    id: row.id,
    name: row.name,
    description: row.description ?? undefined,
    parentId: row.parent_id, // Collection allows null here, so no conversion
    color: row.color ?? undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// Collection object → database row. "?? null" does the opposite conversion.
// paperIds is left out on purpose: a paper's folder is stored on the paper itself
// (papers.collection_id), so the collection doesn't need its own list.
function collectionToRow(collection: Collection): CollectionRow {
  return {
    id: collection.id,
    name: collection.name,
    description: collection.description ?? null,
    parent_id: collection.parentId ?? null,
    color: collection.color ?? null,
    created_at: collection.createdAt,
    updated_at: collection.updatedAt,
  };
}

/**
 * Save or update a collection.
 * "upsert" = insert if the id is new, update if it already exists.
 */
export async function saveCollection(collection: Collection): Promise<void> {
  // Every Supabase call returns an object with "data" and "error".
  // We only need "error" here, so we unpack just that.
  const { error } = await supabase
    .from(COLLECTIONS_TABLE)
    .upsert(collectionToRow(collection));

  // Supabase does NOT throw on failure; it hands you the error instead.
  // We throw it ourselves so the hooks' try/catch blocks still work as before.
  if (error) throw error;
}

/**
 * Fetch all of the logged-in user's collections.
 * We don't filter by user here: RLS only lets Postgres return your own rows.
 */
export async function getAllCollections(): Promise<Collection[]> {
  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .select('*') // "*" = every column
    .order('created_at', { ascending: true }); // oldest folders first

  if (error) throw error;

  // "data ?? []": if data is null, use an empty array instead.
  // "as CollectionRow[]" tells TypeScript what shape the rows have.
  return ((data ?? []) as CollectionRow[]).map(rowToCollection);
}

/**
 * Find one collection by id, or null if it doesn't exist.
 */
export async function getCollectionById(
  id: string
): Promise<Collection | null> {
  const { data, error } = await supabase
    .from(COLLECTIONS_TABLE)
    .select('*')
    .eq('id', id) // "eq" = WHERE id equals this value
    .maybeSingle(); // one row or null (no error if nothing matches)

  if (error) throw error;
  return data ? rowToCollection(data as CollectionRow) : null;
}

/**
 * Permanently delete a collection.
 * Postgres then automatically empties parent_id on its sub-folders and
 * collection_id on its papers ("on delete set null" in the schema).
 */
export async function deleteCollectionFromDB(id: string): Promise<void> {
  const { error } = await supabase
    .from(COLLECTIONS_TABLE)
    .delete()
    .eq('id', id);

  if (error) throw error;
}
