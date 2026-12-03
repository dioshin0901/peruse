// app/types/auth.ts
// Shapes shared between useAuth (which produces them) and LoginScreen
// (which reads them). Keeping them here means neither file has to import
// from the other, the same way Paper lives in types/paper.ts.

// What comes back after trying to create an account.
export interface SignUpResult {
  // An error message to show, or null if sign-up worked.
  error: string | null;

  // true  = Supabase sent a confirmation email; the user must click it first.
  // false = the account is ready and the user is already signed in.
  needsConfirmation: boolean;
}
