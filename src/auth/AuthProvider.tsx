import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { authService } from '../services/ipc';
import { roleAtLeast, type AuthStatus, type Role } from '../types';
import { AuthContext, type AuthContextValue } from './context';

/** How often real user input is reported to the main process (it owns the idle timer). */
const TOUCH_EVERY_MS = 30_000;

export const AuthProvider: React.FC<{ initial: AuthStatus; children: React.ReactNode }> = ({ initial, children }) => {
  const [status, setStatus] = useState<AuthStatus>(initial);
  const lastTouch = useRef(0);

  const refresh = useCallback(async () => {
    setStatus(await authService.status());
  }, []);

  // The main process pushes a new status when it locks the session after inactivity.
  useEffect(() => authService.onChanged(setStatus), []);

  // Report real activity (not background polling), throttled.
  useEffect(() => {
    if (!status.user || status.locked) return;
    const onActivity = () => {
      const now = Date.now();
      if (now - lastTouch.current > TOUCH_EVERY_MS) {
        lastTouch.current = now;
        authService.touch().catch(() => {});
      }
    };
    const events: (keyof WindowEventMap)[] = ['mousedown', 'keydown', 'wheel', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, onActivity, { passive: true }));
    return () => events.forEach((e) => window.removeEventListener(e, onActivity));
  }, [status.user, status.locked]);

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
