// tailwind.config.ts
// NEW (visual overhaul): Peruse's colours and fonts, defined ONCE here.
//
// Tailwind reads this file when it builds the CSS. Every colour listed under
// theme.extend.colors becomes a family of classes automatically:
//   olive: { 700: '#2D4233' }  →  bg-olive-700, text-olive-700, border-olive-700,
//                                 ring-olive-700, bg-olive-700/50 (50% see-through)...
// So a component can write "bg-olive-700" instead of the raw "bg-[#2D4233]",
// and changing a hex code here re-colours the whole app at once.
//
// "extend" means ADD to Tailwind's built-in colours (gray, red, yellow...)
// rather than replace them. Highlight and collection colours still use those.

import type { Config } from 'tailwindcss';

const config: Config = {
  // Which files Tailwind scans for class names. It must include .ts files too,
  // because app/styles/*.ts hold class names (ui.ts, highlightColors.ts...).
  content: ['./app/**/*.{js,ts,jsx,tsx,mdx}'],

  theme: {
    extend: {
      colors: {
        // The accent: buttons, the selected item, links, focus rings.
        // 700 and 600 are the two greens the app already used
        // (#2D4233 for buttons, #3A5442 for their hover).
        olive: {
          50: '#F3F5EF', // faint tint: selected rows, success boxes
          100: '#E4E9DC',
          200: '#C9D3BA', // tinted borders
          300: '#A3B28F', // link underlines
          400: '#7A8C66',
          500: '#5A6E4E',
          600: '#3A5442', // hover on primary buttons
          700: '#2D4233', // primary buttons, active icons
          800: '#22332A', // text on olive tints
          900: '#18241D',
        },
        // The neutrals. A warm brown-grey replaces Tailwind's cold "gray",
        // so borders, backgrounds AND text all belong to the same family.
        sepia: {
          50: '#FBF8F3', // panel backgrounds (sidebar, notes), hover
          100: '#F4EEE3', // hover on sepia-50, PDF canvas
          200: '#E8DFCF', // every border and divider
          300: '#D7C9B1', // stronger borders (drop zone)
          400: '#BBA88A', // placeholders, disabled text, empty icons
          500: '#9A8566', // icons
          600: '#7A664B', // muted text: labels, metadata
          700: '#5C4C38', // secondary text: authors, journal
          800: '#3F3428', // body text in controls
          900: '#2A231C', // headings, titles
        },
      },
      fontFamily: {
        // The CSS variables are created by next/font in app/layout.tsx.
        // The names after them are fallbacks while the font downloads.
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        serif: ['var(--font-serif)', 'Georgia', 'serif'],
      },
    },
  },
  plugins: [],
};

export default config;
