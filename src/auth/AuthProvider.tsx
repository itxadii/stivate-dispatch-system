import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { authService } from '../services/ipc';
import { roleAtLeast, type AuthStatus, type Role } from '../types';
import { AuthContext, type AuthContextValue } from './context';

export const AuthProvider: React.FC<{ initial: AuthStatus; children: React.ReactNode }> = ({ initial, children }) => {
  const [status, setStatus] = useState<AuthStatus>(initial);

  const refresh = useCallback(async () => {
    setStatus(await authService.status());
  }, []);

  // The main process can push a new status (sign-in lasts until Sign out or the app closes; no idle time-out).
  useEffect(() => authService.onChanged(setStatus), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      refresh,
      setStatus,
      signOut: async () => setStatus(await authService.logout()),
      lockNow: async () => setStatus(await authService.lock()),
      // Ignores the lock on purpose: open pages stay as they are under the lock overlay.
      can: (min: Role) => Boolean(status.user && roleAtLeast(status.user.role, min)),
    }),
    [status, refresh],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};
