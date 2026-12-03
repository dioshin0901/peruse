'use client';

// app/components/LoginScreen.tsx
// Shown when nobody is logged in. Signs in (or creates an account) with an
// email and password, and keeps the magic link as a backup option.
// It receives every auth action as a prop, so it still knows nothing about Supabase.
// CHANGED (visual overhaul): only classNames. The black button and grey boxes
// became the app's slate/green controls from styles/ui.ts.

import React, { useState } from 'react';
import { Eye, EyeOff, Loader2, LogIn, Mail, UserPlus } from 'lucide-react';
import type { SignUpResult } from '../types/auth';
import { button, errorText, input, noticeSuccess, popover } from '../styles/ui';

export interface LoginScreenProps {
  onSignIn: (email: string, password: string) => Promise<string | null>;
  onSignUp: (email: string, password: string) => Promise<SignUpResult>;
  onSendMagicLink: (email: string) => Promise<string | null>;
}

// "type" gives a name to a union, so it can be reused below.
type Mode = 'signIn' | 'signUp';
type Status = 'idle' | 'working' | 'linkSent' | 'confirmSent' | 'error';

// Supabase's default minimum password length.
const MIN_PASSWORD_LENGTH = 6;

// NEW: the look of the small label above each box.
const labelClass = 'mb-1 block text-xs font-medium text-neutral-700';

export default function LoginScreen({
  onSignIn,
  onSignUp,
  onSendMagicLink,
}: LoginScreenProps) {
  const [mode, setMode] = useState<Mode>('signIn');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [status, setStatus] = useState<Status>('idle');
  const [errorMessage, setErrorMessage] = useState('');

  // A "derived" value: worked out from state, not stored separately.
  const isWorking = status === 'working';

  // Small helper so each error path is one line.
  const showError = (message: string) => {
    setErrorMessage(message);
    setStatus('error');
  };

  // Runs when the form is submitted (button click or Enter key).
  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault(); // stop the browser reloading the page
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) return;

    setStatus('working');

    if (mode === 'signIn') {
      const error = await onSignIn(trimmedEmail, password);
      if (error) showError(error);
      // On success there's nothing to do here: useAuth gets the new session,
      // page.tsx re-renders, and this whole screen is replaced by the library.
      return;
    }

    // mode === 'signUp'
    const result = await onSignUp(trimmedEmail, password);
    if (result.error) {
      showError(result.error);
    } else if (result.needsConfirmation) {
      setStatus('confirmSent');
    }
    // Otherwise the account is ready and signed in; page.tsx swaps screens.
  };

  // The backup option: email a one-click sign-in link instead.
  const handleMagicLink = async () => {
    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      showError('Type your email above first.');
      return;
    }
    setStatus('working');
    const error = await onSendMagicLink(trimmedEmail);
    if (error) showError(error);
    else setStatus('linkSent');
  };

  // Flip between "Sign in" and "Create account", clearing old messages.
  const switchMode = () => {
    setMode(mode === 'signIn' ? 'signUp' : 'signIn');
    setStatus('idle');
    setErrorMessage('');
  };

  // Both "check your email" stages share one message box.
  const emailSent = status === 'linkSent' || status === 'confirmSent';

  return (
    <div className="flex h-screen w-screen items-center justify-center bg-neutral-50 p-4">
      {/* The card: the shared popover look (white, slate border, soft shadow). */}
      <div className={`${popover} w-full max-w-sm p-8`}>
        {/* CHANGED: the same serif wordmark as the header. */}
        <h1 className="font-serif text-2xl font-semibold text-accent-800">Peruse</h1>
        <p className="mt-1 text-sm text-neutral-600">
          {mode === 'signIn'
            ? 'Sign in to open your library.'
            : 'Create an account to start your library.'}
        </p>

        {emailSent ? (
          <div className="mt-6 space-y-3">
            <div className={noticeSuccess}>
              Check <span className="font-medium">{email}</span>{' '}
              {status === 'linkSent'
                ? 'for a sign-in link. Open it in this same browser.'
                : 'to confirm your account. The link will sign you in.'}
            </div>
            <button
              type="button"
              onClick={() => setStatus('idle')}
              className={button('ghost', 'sm')}
            >
              ← Back
            </button>
          </div>
        ) : (
          <>
            {/* space-y-4: the same 16px between every field. */}
            <form onSubmit={handleSubmit} className="mt-6 space-y-4">
              {/* htmlFor links a label to the input with the same id,
                  so clicking the label focuses the box. */}
              <div>
                <label htmlFor="login-email" className={labelClass}>
                  Email
                </label>
                <input
                  id="login-email"
                  type="email"
                  required
                  autoFocus
                  autoComplete="email"
                  placeholder="you@example.com"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={input}
                />
              </div>

              <div>
                <label htmlFor="login-password" className={labelClass}>
                  Password
                </label>
                {/* "relative" lets the eye button sit inside the box. */}
                <div className="relative">
                  <input
                    id="login-password"
                    // Swapping the type between 'password' and 'text' is
                    // what hides or shows the characters.
                    type={showPassword ? 'text' : 'password'}
                    required
                    // Only enforce a minimum when creating an account.
                    minLength={mode === 'signUp' ? MIN_PASSWORD_LENGTH : undefined}
                    // Tells browser password managers what to do:
                    // fill a saved password, or offer to save a new one.
                    autoComplete={
                      mode === 'signIn' ? 'current-password' : 'new-password'
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    // pr-9 leaves room for the eye button inside the box.
                    className={`${input} pr-9`}
                  />
                  <button
                    type="button" // "button", not "submit": must not send the form
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute inset-y-0 right-0 flex items-center px-2.5 text-neutral-400 hover:text-neutral-700"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
                {mode === 'signUp' && (
                  <p className="mt-1 text-xs text-neutral-500">
                    At least {MIN_PASSWORD_LENGTH} characters.
                  </p>
                )}
              </div>

              <button
                type="submit"
                disabled={isWorking}
                className={`${button('primary')} w-full`}
              >
                {isWorking ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : mode === 'signIn' ? (
                  <LogIn className="h-4 w-4" />
                ) : (
                  <UserPlus className="h-4 w-4" />
                )}
                {mode === 'signIn' ? 'Sign in' : 'Create account'}
              </button>

              {status === 'error' && <p className={errorText}>{errorMessage}</p>}
            </form>

            {/* Backup option, only offered when signing in. */}
            {mode === 'signIn' && (
              <>
                {/* NEW: an "or" divider between the two ways in. */}
                <div className="my-4 flex items-center gap-3 text-[11px] uppercase tracking-wider text-neutral-400">
                  <span className="h-px flex-1 bg-neutral-200" />
                  or
                  <span className="h-px flex-1 bg-neutral-200" />
                </div>
                <button
                  type="button"
                  onClick={handleMagicLink}
                  disabled={isWorking}
                  className={`${button('secondary')} w-full`}
                >
                  <Mail className="h-4 w-4 text-neutral-500" />
                  Email me a sign-in link
                </button>
              </>
            )}

            <p className="mt-6 text-center text-xs text-neutral-600">
              {mode === 'signIn' ? 'New to Peruse? ' : 'Already have an account? '}
              <button
                type="button"
                onClick={switchMode}
                className="font-medium text-accent-700 hover:underline"
              >
                {mode === 'signIn' ? 'Create an account' : 'Sign in'}
              </button>
            </p>
          </>
        )}
      </div>
    </div>
  );
}
