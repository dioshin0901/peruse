// app/styles/ui.ts
// NEW (visual overhaul): the look of every common control, written ONCE.
//
// Before, each component typed its own classes for buttons, menus and inputs,
// so the same kind of thing came out slightly different in each file
// (h-14 vs h-12 bars, rounded vs rounded-md, px-2 vs px-3, gray vs #2D4233...).
// Now components import from here, e.g.
//     import { button } from '@/app/styles/ui';
//     <button className={button('primary')}>New Paper</button>
// and if a button should look different, it changes here, everywhere at once.
//
// Same idea as highlightColors.ts: class names written out in full, in a .ts
// file that tailwind.config's "content" scans, so Tailwind generates them.
//
// THE RULES these follow (so new components can follow them too):
//   Heights   - bars: h-12 (main bars) or h-10 (toolbars under them)
//             - controls: h-8 (md) in main bars and forms,
//               h-7 (sm) in h-10 toolbars and dense lists,
//               h-6 for the tiny icon buttons inside an h-8 list row
//   Corners   - rounded-md on controls, rounded-lg on popovers and cards
//   Borders   - always 1px border-neutral-200
//   Text      - text-sm in controls, text-xs for metadata,
//               11px uppercase for section labels
//   Icons     - h-4 w-4 in md controls, h-3.5 w-3.5 in sm ones
//   Colour    - accent (green) for "selected / primary", neutral (slate) for
//               everything else,
//               red only for destructive actions

// ---------- Focus ----------
// focus-visible = only when reached with the keyboard (Tab), not on mouse clicks.
// ring-accent-600/30 = a green ring at 30% opacity, drawn outside the element.
const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-600/30';

// ---------- Buttons ----------

// A union type: only these words are allowed as arguments.
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md';

// The part every button shares.
const buttonBase = `inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${focusRing}`;

// Record<A, B> = one entry for every A. TypeScript complains if one is missing.
const BUTTON_VARIANT: Record<ButtonVariant, string> = {
  // The ONE main action of a bar (New Paper, Sign in, Save note).
  primary: 'bg-accent-700 text-white hover:bg-accent-600',
  // Everything else that needs to look clickable (Export, Search, Cancel).
  secondary: 'border border-neutral-200 bg-white text-neutral-800 hover:bg-neutral-50',
  // Quiet actions that sit in a bar (Back).
  ghost: 'text-neutral-700 hover:bg-neutral-100 hover:text-neutral-900',
  // Destructive.
  danger: 'border border-red-200 bg-white text-red-700 hover:bg-red-50',
};

// Size is kept separate from colour on purpose: if "h-8" and "h-7" were both
// in one class list, which one wins depends on Tailwind's CSS order, not on
// which you wrote last. A function that picks exactly one avoids that.
const BUTTON_SIZE: Record<ButtonSize, string> = {
  md: 'h-8 px-3 text-sm',
  sm: 'h-7 px-2.5 text-xs',
};

// "= 'secondary'" gives the argument a default, so button() alone works.
export function button(
  variant: ButtonVariant = 'secondary',
  size: ButtonSize = 'md'
): string {
  return `${buttonBase} ${BUTTON_VARIANT[variant]} ${BUTTON_SIZE[size]}`;
}

// A square button holding only an icon (sign out, zoom, close...).
export function iconButton(size: ButtonSize = 'md'): string {
  const box = size === 'md' ? 'h-8 w-8' : 'h-6 w-6';
  return `inline-flex ${box} shrink-0 items-center justify-center rounded-md text-neutral-500 transition-colors hover:bg-neutral-100 hover:text-neutral-900 disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent ${focusRing}`;
}

// A button that stays "pressed" while something is open (Figures & Tables).
export function toggleButton(isOn: boolean): string {
  return isOn
    ? `${buttonBase} ${BUTTON_SIZE.md} border border-accent-200 bg-accent-50 text-accent-800 hover:bg-accent-100`
    : button('secondary');
}

// ---------- Segmented switch (List | Graph, PDF | Reading) ----------
// The outer track. 'md' (h-8) lines up with md buttons in a main bar;
// 'sm' (h-7) fits the shorter h-10 toolbars.
export function segmented(size: ButtonSize = 'md'): string {
  const height = size === 'md' ? 'h-8' : 'h-7';
  return `inline-flex ${height} shrink-0 items-center gap-0.5 rounded-md border border-neutral-200 bg-neutral-50 p-0.5`;
}

// One option inside the track. The chosen one becomes a raised white tab.
export function segmentedItem(isActive: boolean): string {
  return `inline-flex h-full items-center gap-1.5 rounded px-2.5 text-sm font-medium transition-colors ${focusRing} ${
    isActive
      ? 'bg-white text-accent-800 shadow-sm'
      : 'text-neutral-600 hover:text-neutral-900'
  }`;
}

// ---------- Text inputs ----------
const fieldBase =
  'w-full rounded-md border border-neutral-200 bg-white text-sm text-neutral-900 placeholder:text-neutral-400 transition-colors focus:border-accent-600 focus:outline-none focus:ring-2 focus:ring-accent-600/20';

// One-line boxes: same h-8 as buttons, so a box and its button line up.
export const input = `${fieldBase} h-8 px-2.5`;
// Multi-line boxes: height comes from rows={...}, so no fixed h-.
export const textarea = `${fieldBase} px-2.5 py-1.5 leading-snug`;

// ---------- Bars ----------
// Main bars: the app header, the reader's top bar, and the headers of the
// notes / figures panels beside it, all h-12, so their bottom borders meet.
export const barPrimary =
  'flex h-12 shrink-0 items-center gap-2 border-b border-neutral-200 bg-white px-4';

// Toolbars under a main bar: the sidebar's "Library" row, the List/Graph row
// and the PDF zoom row, all h-10, so the sidebar and the list line up.
export const barSecondary =
  'flex h-10 shrink-0 items-center gap-2 border-b border-neutral-200 px-4';

// ---------- Labels ----------
// Small capitals above a group: "LIBRARY", "UPLOAD PDF", "NOTES", "ABSTRACT".
export const sectionLabel =
  'text-[11px] font-semibold uppercase tracking-wider text-neutral-600';

// A little rounded count: "12" next to Notes, "3 notes" in the paper table.
export const countPill =
  'inline-flex h-5 min-w-[1.25rem] items-center justify-center rounded-full bg-neutral-100 px-1.5 text-[11px] font-medium tabular-nums text-neutral-700';

// ---------- Popovers and menus ----------
// Every floating box: dropdowns, the right-click menus, the New Paper panel.
export const popover =
  'rounded-lg border border-neutral-200 bg-white shadow-lg shadow-neutral-900/5';

// One row of a menu. h-8, like buttons, so menus feel the same size everywhere.
export const menuItem =
  'flex h-8 w-full items-center gap-2 px-3 text-left text-sm text-neutral-800 transition-colors hover:bg-neutral-50 disabled:cursor-default disabled:text-neutral-400 disabled:hover:bg-transparent';

// The red "Delete" row.
export const menuItemDanger =
  'flex h-8 w-full items-center gap-2 px-3 text-left text-sm text-red-700 transition-colors hover:bg-red-50';

// The "← Move to" header row at the top of a sub-menu.
export const menuHeader = `${menuItem} mb-1 border-b border-neutral-100 text-[11px] font-semibold uppercase tracking-wider text-neutral-600`;

// A thin line between groups of menu items.
export const menuDivider = 'my-1 border-t border-neutral-100';

// The icon at the start of a menu row.
export const menuIcon = 'h-4 w-4 shrink-0 text-neutral-500';

// ---------- Lists ----------
// A row in the sidebar tree (and "All Papers" above it).
export function listRow(isActive: boolean): string {
  return `group flex h-8 cursor-pointer items-center gap-1.5 rounded-md pr-1 text-sm transition-colors ${
    // accent-100, not accent-50: the sidebar is already neutral-50, and the
    // fainter tint barely showed against it.
    isActive
      ? 'bg-accent-100 font-medium text-accent-900'
      : 'text-neutral-800 hover:bg-neutral-100'
  }`;
}

// ---------- Links ----------
// Underlined green text: figure references, "Open the paper's page".
export const link =
  'text-accent-700 underline decoration-accent-300 underline-offset-2 transition-colors hover:decoration-accent-700';

// ---------- Messages ----------
// Boxes that tell you something happened.
export const noticeSuccess =
  'rounded-md border border-accent-200 bg-accent-50 px-3 py-2 text-sm text-accent-800';
export const noticeInfo =
  'rounded-md border border-neutral-200 bg-neutral-50 px-3 py-2 text-xs text-neutral-600';
export const errorText = 'text-xs text-red-700';
