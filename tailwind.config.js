// tailwind.config.js
// Peruse's colours and fonts, defined ONCE here.
//
// Tailwind looks for its config file in this order:
//   tailwind.config.js → .cjs → .mjs → .ts
// and uses the FIRST one it finds, so keep only this one.
//
// Every colour below becomes a family of classes automatically:
//   accent: { 700: '#1F5F46' }  →  bg-accent-700, text-accent-700, border-accent-700...
//
// CHANGED (slate and forest scheme): the two families are now named by their
// JOB, not their colour: "accent" and "neutral" (they were "olive" and "sepia").
// So a future scheme change only edits the hex codes below; no component
// would be left with a misleading name like "sepia" on a grey.
//
// "extend" means ADD to Tailwind's built-in colours rather than replace them.
// (Tailwind ships its own "neutral" greys; our stops simply take their place.)

/** @type {import('tailwindcss').Config} */
// ↑ a "JSDoc" comment: it gives this plain JS file TypeScript-style autocomplete.
module.exports = {
  // Which files Tailwind scans for class names. It must include .ts files,
  // because app/styles/*.ts hold class names (ui.ts, highlightColors.ts...).
  content: [
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
  ],

  theme: {
    extend: {
      colors: {
        // ACCENT: a deep forest green, for buttons, the selected item,
        // links and focus rings. 700 is the main button colour.
        accent: {
          50: '#EEF6F2', // faint tint
          100: '#DDEDE5', // selected rows
          200: '#BAD9CA', // tinted borders
          300: '#8FC0A8', // link underlines
          400: '#5E9E81',
          500: '#3A7F62',
          600: '#2A6E53', // hover on primary buttons
          700: '#1F5F46', // primary buttons, active icons
          800: '#174A37', // text on green tints
          900: '#123D2C',
        },
        // NEUTRAL: cool blue-greys ("slate"), for every border, background
        // and line of text. Almost colourless, so the green does the talking.
        neutral: {
          50: '#F8FAFC', // panel backgrounds (sidebar, notes), hover
          100: '#F1F5F9', // hover on neutral-50, PDF canvas
          200: '#E2E8F0', // every border and divider
          300: '#CBD5E1', // stronger borders (drop zone)
          400: '#94A3B8', // placeholders, disabled text, empty icons
          500: '#64748B', // icons
          600: '#475569', // muted text: labels, metadata
          700: '#334155', // secondary text: authors, journal
          800: '#1E293B', // body text in controls
          900: '#0F172A', // headings, titles
        },
      },
      fontFamily: {
        // The CSS variables are created by next/font in app/layout.tsx.
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        serif: ['var(--font-serif)', 'Georgia', 'serif'],
      },
    },
  },
  plugins: [],
};
