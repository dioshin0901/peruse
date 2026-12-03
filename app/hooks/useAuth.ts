// app/hooks/useAuth.ts
// Tracks who is logged in, and offers sign-in / sign-up / sign-out actions.
// Components never talk to Supabase Auth directly; they use this hook,
// the same way they use useLibrary() instead of calling the database.

import { useState, useEffect, useCallback } from 'react';

// "import type" brings in only TypeScript types, not real code.
// Session = the login record (who you are, plus a temporary access token).
import type { Session } from '@supabase/supabase-js';

import { supabase } from '../services/supabaseClient';
import type { SignUpResult } from '../types/auth'; // NEW

export function useAuth() {
  // The current login, or null when logged out.
  const [session, setSession] = useState<Session | null>(null);

  // True until we've checked whether a login was already saved in the browser.
  // Without this, the login screen would flash briefly on every page load.
  const [isLoading, setIsLoading] = useState<boolean>(true);

  useEffect(() => {
    // Step A: check for a saved login once, when the hook first runs.
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setIsLoading(false);
    });

    // Step B: listen for future changes. This now also fires when a
    // password sign-in succeeds, which is how page.tsx learns to swap
    // the login screen for the library.
    const { data } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession);
    });

    // Step C: stop listening when the component using this hook disappears.
    return () => data.subscription.unsubscribe();
  }, []); // [] = run this effect only once.

  /**
   * NEW: signs in with an email and password.
   * Returns an error message, or null if it worked.
   */
  const signInWithPassword = useCallback(
    async (email: string, password: string): Promise<string | null> => {
      // Supabase checks the password against its stored (hashed) copy.
      // On success it saves the session in the browser and fires
      // onAuthStateChange, so we don't need to call setSession here.
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });
      return error?.message ?? null;
    },
    []
  );

  /**
   * NEW: creates an account with an email and password.
   * Returns a SignUpResult (see types/auth.ts).
   */
  const signUpWithPassword = useCallback(
    async (email: string, password: string): Promise<SignUpResult> => {
      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          // Where the confirmation email's link sends you back to.
          emailRedirectTo: window.location.origin,
        },
      });

      // Case 1: Supabase refused (e.g. password too short).
      if (error) {
        return { error: error.message, needsConfirmation: false };
      }

      // Case 2: the email is already registered. For privacy, Supabase
      // doesn't say so with an error; instead it returns a user whose
      // "identities" list is empty. "?." guards against identities being missing.
      if (data.user && data.user.identities?.length === 0) {
        return {
          error:
            'An account with this email already exists. Sign in instead, or use the email link.',
          needsConfirmation: false,
        };
      }

      // Case 3: success. If "Confirm email" is on in Supabase, there is no
      // session yet (data.session is null) until the user clicks the link.
      return { error: null, needsConfirmation: data.session === null };
    },
    []
  );

  /**
   * Sends a magic-link email (renamed from signInWithEmail, otherwise unchanged).
   * Kept as a backup: it works even if you forget your password.
   */
  const sendMagicLink = useCallback(
    async (email: string): Promise<string | null> => {
      const { error } = await supabase.auth.signInWithOtp({
        email,
        options: { emailRedirectTo: window.location.origin },
      });
      return error?.message ?? null;
    },
    []
  );

  const signOut = useCallback(async (): Promise<void> => {
    await supabase.auth.signOut();
  }, []);

  return {
    session,
    user: session?.user ?? null,
    isLoading,
    signInWithPassword, // NEW
    signUpWithPassword, // NEW
    sendMagicLink, // renamed
    signOut,
  };
}
