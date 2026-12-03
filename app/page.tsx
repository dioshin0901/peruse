'use client';

// app/page.tsx
// A thin "gate": it checks login, then shows one of three screens.

import { Loader2 } from 'lucide-react';
import { useAuth } from './hooks/useAuth';
import LoginScreen from './components/LoginScreen';
import LibraryWorkspace from './components/LibraryWorkspace';

export default function Page() {
  const auth = useAuth();

  // Screen 1: still checking for a saved login. Show a spinner.
  // CHANGED: the pale background the login screen uses, so there's no
  // white → grey flash when the login screen appears.
  if (auth.isLoading) {
    return (
      <div className="flex h-screen items-center justify-center bg-neutral-50">
        <Loader2 className="h-6 w-6 animate-spin text-neutral-400" />
      </div>
    );
  }

  // Screen 2: nobody logged in.
  if (!auth.user) {
    return (
      <LoginScreen
        onSignIn={auth.signInWithPassword}
        onSignUp={auth.signUpWithPassword}
        onSendMagicLink={auth.sendMagicLink}
      />
    );
  }

  // Screen 3: logged in. Show the library.
  return (
    <LibraryWorkspace userEmail={auth.user.email} onSignOut={auth.signOut} />
  );
}
