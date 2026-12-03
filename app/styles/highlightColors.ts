// app/styles/highlightColors.ts
// Highlight colours used by more than one component (PdfPagesView, MarkedText, NotesList).
// Written once here, so they can never disagree.
//
// Record<A, B> = "an object with one entry for every A, each holding a B".
// Because A is Highlight['color'], TypeScript complains if a colour is missing.
// Tailwind finds these class names because tailwind.config scans app/**/*.ts too.

import { Highlight } from '@/app/types/paper';

// The order the colour buttons appear in.
export const HIGHLIGHT_COLORS: Highlight['color'][] = ['yellow', 'green', 'red', 'blue'];

// See-through fill, for highlights drawn over text.
// CHANGED: -200/60 instead of -300/50: a touch softer, so highlights sit
// on the warm page instead of shouting over it.
export const HIGHLIGHT_BG: Record<Highlight['color'], string> = {
  yellow: 'bg-yellow-200/70',
  green: 'bg-green-200/60',
  red: 'bg-red-200/60',
  blue: 'bg-blue-200/60',
};

// Solid fill, for the round colour-picker buttons.
export const HIGHLIGHT_SWATCH: Record<Highlight['color'], string> = {
  yellow: 'bg-yellow-300',
  green: 'bg-green-300',
  red: 'bg-red-300',
  blue: 'bg-blue-300',
};

// NEW: the coloured stripe down the left edge of a note card.
// Note cards are now white (so a long list doesn't become a wall of colour);
// the stripe says which colour the highlight is.
export const HIGHLIGHT_STRIPE: Record<Highlight['color'], string> = {
  yellow: 'border-l-yellow-400',
  green: 'border-l-green-400',
  red: 'border-l-red-400',
  blue: 'border-l-blue-400',
};
