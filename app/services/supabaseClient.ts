// app/services/supabaseClient.ts
// The ONE place that connects to Supabase. Every other file imports `supabase`
// from here, the same way your repositories import openDB() from openDB.ts.

// createClient is the function from the Supabase library that builds a connection.
import { createClient } from '@supabase/supabase-js';

// process.env holds values from .env.local. Next.js copies NEXT_PUBLIC_ values
// into the browser code when the app is built.
// Their type is "string | undefined", because the file might be missing them.
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const supabaseKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

// Fail loudly with a clear message, instead of a confusing error later.
// After this check, TypeScript knows both values are definitely strings
// (this is "type narrowing", like your `if (!targetPaper) return;`).
if (!supabaseUrl || !supabaseKey) {
  throw new Error(
    'Missing Supabase settings. Add NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY to .env.local, then restart the dev server.'
  );
}

// `export const` makes this one shared connection available to other files.
// Supabase remembers the logged-in session in the browser automatically,
// so you stay signed in after a page reload.
export const supabase = createClient(supabaseUrl, supabaseKey);
