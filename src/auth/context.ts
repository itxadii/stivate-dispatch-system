import { createContext, useContext } from 'react';
import type { AuthStatus, Role } from '../types';

export interface AuthContextValue {
  status: AuthStatus;
  /** Re-read the session from the main process. */
  refresh: () => Promise<void>;
  setStatus: (status: AuthStatus) => void;
  signOut: () => Promise<void>;
  lockNow: () => Promise<void>;
  /** True when the signed-in user has at least this role. UI only: the main process enforces it again. */
  can: (min: Role) => boolean;
}

export const AuthContext = createContext<AuthContextValue | null>(null);

export const useAuth = (): AuthContextValue => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside <AuthProvider>');
  return ctx;
};
