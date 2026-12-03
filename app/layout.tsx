import './globals.css';
import type { Metadata } from 'next';
// CHANGED: a serif is loaded alongside Inter, for the reading view and the wordmark.
import { Inter, Source_Serif_4 } from 'next/font/google';

// "variable" makes next/font create a CSS variable (here --font-sans) instead of
// a class. tailwind.config.ts points font-sans / font-serif at these variables,
// so the ordinary Tailwind classes use the downloaded fonts.
const inter = Inter({ subsets: ['latin'], variable: '--font-sans' });
const serif = Source_Serif_4({ subsets: ['latin'], variable: '--font-serif' });

// CHANGED: the tab title said "Create Next App". The Bolt preview images are gone too.
export const metadata: Metadata = {
  title: 'Peruse',
  description: 'One stop for reading and organising scientific papers',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    // Both variables go on <html>, so every element inside can use either font.
    <html lang="en" className={`${inter.variable} ${serif.variable}`}>
      <body>{children}</body>
    </html>
  );
}
