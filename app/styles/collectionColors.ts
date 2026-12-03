// app/styles/collectionColors.ts
// The colours a collection can be labelled with in the sidebar.
// Same idea as highlightColors.ts: the Tailwind class names are written out
// in full here, once, so Tailwind's scanner can find them (it can't see
// class names that are glued together at runtime, like `bg-${color}-200`).

// "as const" makes TypeScript remember the exact words ('red', 'orange', ...)
// instead of just "some strings". That lets us build a type from the list below.
export const COLLECTION_COLORS = [
  'red',
  'orange',
  'yellow',
  'green',
  'blue',
  'purple',
  'pink',
] as const;

// typeof COLLECTION_COLORS[number] = "any one item of that list",
// i.e. 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple' | 'pink'.
export type CollectionColor = (typeof COLLECTION_COLORS)[number];

// The pill drawn behind a collection's name.
// CHANGED: -100 fill / -800 text (was -200 / -900): paler, so seven bright
// colours don't overpower the grey sidebar, and still readable.
export const COLLECTION_BG: Record<CollectionColor, string> = {
  red: 'bg-red-100 text-red-800',
  orange: 'bg-orange-100 text-orange-800',
  yellow: 'bg-yellow-100 text-yellow-800',
  green: 'bg-green-100 text-green-800',
  blue: 'bg-blue-100 text-blue-800',
  purple: 'bg-purple-100 text-purple-800',
  pink: 'bg-pink-100 text-pink-800',
};

// Solid circles for the colour picker in the right-click menu.
export const COLLECTION_SWATCH: Record<CollectionColor, string> = {
  red: 'bg-red-400',
  orange: 'bg-orange-400',
  yellow: 'bg-yellow-400',
  green: 'bg-green-400',
  blue: 'bg-blue-400',
  purple: 'bg-purple-400',
  pink: 'bg-pink-400',
};

// A "type guard": returns true/false like any function, but the
// "value is CollectionColor" return type also tells TypeScript that, inside
// an `if (isCollectionColor(x))`, x is definitely one of our colour names.
// Collection.color is a plain string in the database, so older collections
// may hold something else (e.g. the old default '#6366F1'). Those get no pill.
export function isCollectionColor(value?: string | null): value is CollectionColor {
  return COLLECTION_COLORS.includes(value as CollectionColor);
}
