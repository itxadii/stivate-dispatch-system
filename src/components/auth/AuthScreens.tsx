import React, { useState } from 'react';
import { Eye, EyeOff, KeyRound, Lock, LogOut, ShieldCheck, Copy, Check, ArrowLeft } from 'lucide-react';
import { authService, parseIpcError } from '../../services/ipc';
import type { AuthStatus } from '../../types';
import { ROLE_LABELS } from '../../types';
import { useAuth } from '../../auth/context';
import { Modal } from '../Modal';

/* ------------------------------------------------------------------ */
/* Shared pieces                                                       */
/* ------------------------------------------------------------------ */

const PasswordInput: React.FC<{
  id: string;
  value: string;
  onChange: (v: string) => void;
  autoComplete: string;
  autoFocus?: boolean;
  placeholder?: string;
}> = ({ id, value, onChange, autoComplete, autoFocus, placeholder }) => {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        id={id}
        type={show ? 'text' : 'password'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        placeholder={placeholder}
        className="input h-10 pr-10"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-1 top-1/2 -translate-y-1/2 btn btn-ghost btn-sm btn-icon"
        aria-label={show ? 'Hide password' : 'Show password'}
      >
        {show ? <EyeOff size={15} /> : <Eye size={15} />}
      </button>
    </div>
  );
};

/** Local date as YYMMDD (DC numbers use the warehouse's local day, not UTC). */
const todayYYMMDD = () => {
  const d = new Date();
  return `${String(d.getFullYear()).slice(2)}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
};

const FormError: React.FC<{ message: string | null }> = ({ message }) =>
  message ? (
    <div className="alert alert-danger py-2.5 text-xs font-bold" role="alert">
      {message}
    </div>
  ) : null;

/** The area code is the identity of a PC: shown large so nobody mistakes which area they're in. */
const AreaTile: React.FC<{ code: string | null; name: string | null }> = ({ code, name }) => (
  <div className="flex items-center gap-4">
    <div
      className="grid place-items-center w-20 h-20 rounded-xl bg-brand-50 border border-brand-100 text-brand-700 font-black text-3xl leading-none"
      aria-hidden
    >
      {code || '—'}
    </div>
    <div className="min-w-0">
      <p className="text-xs font-bold text-slate-500">Dispatch area</p>
      <p className="text-lg font-bold text-slate-900 truncate">{name || 'Not set up'}</p>
      {code && <p className="text-xs text-slate-500">DC numbers start with DC-{code}-</p>}
    </div>
  </div>
);

const AuthShell: React.FC<{ children: React.ReactNode; wide?: boolean }> = ({ children, wide }) => (
  <div className="min-h-screen w-full overflow-y-auto bg-slate-100 flex items-center justify-center p-4 sm:p-8">
    <div className={`w-full ${wide ? 'max-w-xl' : 'max-w-md'} space-y-5`}>
      <img src="logo.png" alt="i3pl" className="h-12 w-auto mx-auto" />
      <div className="card p-6 sm:p-8 space-y-6">{children}</div>
      <p className="text-center text-2xs text-slate-400">I3PL Dispatch · works offline on this PC</p>
    </div>
  </div>
);

/* ------------------------------------------------------------------ */
/* First-run setup                                                     */
/* ------------------------------------------------------------------ */

export const SetupScreen: React.FC<{ status: AuthStatus; onDone: (s: AuthStatus) => void }> = ({ status, onDone }) => {
  const [step, setStep] = useState<'area' | 'owner' | 'key'>('area');
  const [areaCode, setAreaCode] = useState('');
  const [areaName, setAreaName] = useState('');
  const [ownerName, setOwnerName] = useState('Aditya');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ recoveryKey: string; backfilled: number; status: AuthStatus } | null>(null);
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);

  const codeValid = /^[A-Z]{2,3}$/.test(areaCode);

  const submitArea = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!codeValid) return setError('Area code must be 2 or 3 letters, for example FWH.');
    if (!areaName.trim()) return setError('Enter the area name, for example F Warehouse.');
    setStep('owner');
  };

  const submitOwner = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < status.policy.minPasswordLength) {
      return setError(`Password must be at least ${status.policy.minPasswordLength} characters.`);
    }
    if (password !== confirm) return setError('The two passwords do not match.');
    setBusy(true);
    try {
      const r = await authService.setup({ areaCode, areaName: areaName.trim(), ownerDisplayName: ownerName.trim(), ownerPassword: password });
      setResult(r);
      setStep('key');
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setBusy(false);
    }
  };

  if (step === 'key' && result) {
    return (
      <AuthShell>
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-slate-900">Save the recovery key</h1>
          <p className="text-sm text-slate-500">
            It's the only way to reset the owner password on this PC. It is shown once and can't be shown again.
          </p>
        </div>
        <div className="panel text-center space-y-3">
          <p className="font-mono text-xl font-bold tracking-wide text-slate-900 select-all break-all">{result.recoveryKey}</p>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              navigator.clipboard?.writeText(result.recoveryKey).then(() => setCopied(true)).catch(() => {});
            }}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        {result.backfilled > 0 && (
          <div className="alert alert-info text-xs">
            {result.backfilled} existing dispatch{result.backfilled === 1 ? ' was' : 'es were'} tagged with area {areaCode}. Their DC numbers
            did not change.
          </div>
        )}
        <label className="flex items-start gap-2.5 text-sm text-slate-700 cursor-pointer">
          <input type="checkbox" className="mt-0.5 w-4 h-4 accent-brand-hover" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
          I've written the recovery key down somewhere safe, away from this PC.
        </label>
        <button type="button" className="btn btn-primary btn-lg w-full" disabled={!saved} onClick={() => onDone(result.status)}>
          Start using the app
        </button>
      </AuthShell>
    );
  }

  return (
    <AuthShell>
      <div className="space-y-1">
        <p className="text-xs font-bold text-slate-500">Set up this PC · step {step === 'area' ? 1 : 2} of 2</p>
        <h1 className="text-xl font-bold text-slate-900">{step === 'area' ? 'Which dispatch area is this PC in?' : 'Create the owner account'}</h1>
        <p className="text-sm text-slate-500">
          {step === 'area'
            ? 'The area code goes into every DC number from now on, so two areas never print the same number. It cannot be changed later.'
            : 'The owner can add other admins, shift leads and operators on this PC.'}
        </p>
      </div>

      {step === 'area' ? (
        <form onSubmit={submitArea} className="space-y-4" noValidate>
          <div>
            <label htmlFor="area-code" className="field-label">Area code</label>
            <input
              id="area-code"
              value={areaCode}
              onChange={(e) => setAreaCode(e.target.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 3))}
              className="input h-12 text-2xl font-black tracking-widest uppercase w-32"
              placeholder="FWH"
              autoFocus
              aria-describedby="area-code-hint"
            />
            <p id="area-code-hint" className="field-hint">
              2–3 letters. First DC number will be{' '}
              <span className="font-mono font-bold text-slate-600">DC-{areaCode || 'FWH'}-{todayYYMMDD()}-001</span>
            </p>
          </div>
          <div>
            <label htmlFor="area-name" className="field-label">Area name</label>
            <input id="area-name" value={areaName} onChange={(e) => setAreaName(e.target.value)} className="input h-10" placeholder="F Warehouse" />
          </div>
          <FormError message={error} />
          <button type="submit" className="btn btn-primary btn-lg w-full">Continue</button>
        </form>
      ) : (
        <form onSubmit={submitOwner} className="space-y-4" noValidate>
          <AreaTile code={areaCode} name={areaName} />
          <div>
            <span className="field-label">Username</span>
            <div className="input h-10 flex items-center bg-slate-50 text-slate-600 font-mono">{status.ownerUsername}</div>
          </div>
          <div>
            <label htmlFor="owner-name" className="field-label">Your name</label>
            <input id="owner-name" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} className="input h-10" />
          </div>
          <div>
            <label htmlFor="owner-pw" className="field-label">Password</label>
            <PasswordInput id="owner-pw" value={password} onChange={setPassword} autoComplete="new-password" autoFocus />
            <p className="field-hint">At least {status.policy.minPasswordLength} characters.</p>
          </div>
          <div>
            <label htmlFor="owner-pw2" className="field-label">Password again</label>
            <PasswordInput id="owner-pw2" value={confirm} onChange={setConfirm} autoComplete="new-password" />
          </div>
          <FormError message={error} />
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => { setError(null); setStep('area'); }}>
              <ArrowLeft size={15} /> Back
            </button>
            <button type="submit" className="btn btn-primary btn-lg flex-1" disabled={busy}>
              {busy ? 'Setting up…' : 'Finish setup'}
            </button>
          </div>
        </form>
      )}
    </AuthShell>
  );
};

/* ------------------------------------------------------------------ */
/* Sign in (+ owner recovery)                                          */
/* ------------------------------------------------------------------ */

export const LoginScreen: React.FC<{ status: AuthStatus; onSignedIn: (s: AuthStatus) => void }> = ({ status, onSignedIn }) => {
  const [mode, setMode] = useState<'login' | 'recover'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const signIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    if (!username.trim() || !password) return setError('Enter your username and password.');
    setBusy(true);
    try {
      onSignedIn(await authService.login(username, password));
    } catch (err) {
      setError(parseIpcError(err).message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  const recover = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await authService.recoverOwner(recoveryKey, newPassword);
      setMode('login');
      setUsername(status.ownerUsername);
      setPassword('');
      setNotice('Owner password reset. Sign in with the new password.');
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthShell>
      <AreaTile code={status.areaCode} name={status.areaName} />
      {mode === 'login' ? (
        <form onSubmit={signIn} className="space-y-4" noValidate>
          <h1 className="text-xl font-bold text-slate-900">Sign in</h1>
          {notice && <div className="alert alert-success py-2.5 text-xs font-bold" role="status">{notice}</div>}
          <div>
            <label htmlFor="username" className="field-label">Username</label>
            <input
              id="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="input h-10"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
            />
          </div>
          <div>
            <label htmlFor="password" className="field-label">Password</label>
            <PasswordInput id="password" value={password} onChange={setPassword} autoComplete="current-password" />
          </div>
          <FormError message={error} />
          <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          <p className="text-xs text-slate-500 text-center">
            Forgot your password? Ask an admin to reset it.{' '}
            <button type="button" className="btn-link font-bold" onClick={() => { setError(null); setMode('recover'); }}>
              Owner recovery
            </button>
          </p>
        </form>
      ) : (
        <form onSubmit={recover} className="space-y-4" noValidate>
          <div className="space-y-1">
            <h1 className="text-xl font-bold text-slate-900">Reset the owner password</h1>
            <p className="text-sm text-slate-500">Use the recovery key that was shown when this PC was set up.</p>
          </div>
          <div>
            <label htmlFor="recovery" className="field-label">Recovery key</label>
            <input
              id="recovery"
              value={recoveryKey}
              onChange={(e) => setRecoveryKey(e.target.value.toUpperCase())}
              className="input h-10 font-mono tracking-wide"
              placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
              autoFocus
              spellCheck={false}
            />
          </div>
          <div>
            <label htmlFor="new-owner-pw" className="field-label">New owner password</label>
            <PasswordInput id="new-owner-pw" value={newPassword} onChange={setNewPassword} autoComplete="new-password" />
          </div>
          <FormError message={error} />
          <div className="flex gap-2">
            <button type="button" className="btn btn-secondary btn-lg" onClick={() => { setError(null); setMode('login'); }}>
              <ArrowLeft size={15} /> Back
            </button>
            <button type="submit" className="btn btn-primary btn-lg flex-1" disabled={busy}>
              <KeyRound size={15} /> Reset password
            </button>
          </div>
        </form>
      )}
    </AuthShell>
  );
};

/* ------------------------------------------------------------------ */
/* Password change (forced for temporary passwords, or from the menu)  */
/* ------------------------------------------------------------------ */

const ChangePasswordForm: React.FC<{ temporary?: boolean; onDone: (s: AuthStatus) => void; onCancel?: () => void }> = ({
  temporary,
  onDone,
  onCancel,
}) => {
  const { status } = useAuth();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.length < status.policy.minPasswordLength) return setError(`New password must be at least ${status.policy.minPasswordLength} characters.`);
    if (next !== confirm) return setError('The two new passwords do not match.');
    setBusy(true);
    try {
      onDone(await authService.changePassword(current, next));
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4" noValidate>
      <div>
        <label htmlFor="cur-pw" className="field-label">{temporary ? 'Temporary password' : 'Current password'}</label>
        <PasswordInput id="cur-pw" value={current} onChange={setCurrent} autoComplete="current-password" autoFocus />
      </div>
      <div>
        <label htmlFor="new-pw" className="field-label">New password</label>
        <PasswordInput id="new-pw" value={next} onChange={setNext} autoComplete="new-password" />
        <p className="field-hint">At least {status.policy.minPasswordLength} characters.</p>
      </div>
      <div>
        <label htmlFor="new-pw2" className="field-label">New password again</label>
        <PasswordInput id="new-pw2" value={confirm} onChange={setConfirm} autoComplete="new-password" />
      </div>
      <FormError message={error} />
      <div className="flex gap-2 justify-end">
        {onCancel && <button type="button" className="btn btn-secondary" onClick={onCancel}>Cancel</button>}
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Saving…' : 'Change password'}
        </button>
      </div>
    </form>
  );
};

export const ForcedPasswordChange: React.FC = () => {
  const { status, setStatus, signOut } = useAuth();
  return (
    <AuthShell>
      <div className="space-y-1">
        <h1 className="text-xl font-bold text-slate-900">Choose your own password</h1>
        <p className="text-sm text-slate-500">
          {status.user?.displayName}, an admin gave you a temporary password. Replace it before continuing.
        </p>
      </div>
      <ChangePasswordForm temporary onDone={setStatus} />
      <button type="button" className="btn btn-ghost btn-sm" onClick={signOut}>
        <LogOut size={14} /> Sign out
      </button>
    </AuthShell>
  );
};

export const ChangePasswordModal: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const { setStatus } = useAuth();
  const [done, setDone] = useState(false);
  return (
    <Modal isOpen={isOpen} onClose={() => { setDone(false); onClose(); }} title="Change password" maxWidth="max-w-md">
      {done ? (
        <div className="space-y-4">
          <div className="alert alert-success text-sm font-bold" role="status">Password changed.</div>
          <div className="flex justify-end">
            <button className="btn btn-primary" onClick={() => { setDone(false); onClose(); }}>Close</button>
          </div>
        </div>
      ) : (
        <ChangePasswordForm onDone={(s) => { setStatus(s); setDone(true); }} onCancel={onClose} />
      )}
    </Modal>
  );
};

/* ------------------------------------------------------------------ */
/* Lock overlay: the app stays mounted underneath, so open work is kept */
/* ------------------------------------------------------------------ */

export const LockOverlay: React.FC = () => {
  const { status, setStatus, signOut } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const unlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setStatus(await authService.unlock(password));
    } catch (err) {
      const { code, message } = parseIpcError(err);
      if (code === 'AUTH_REQUIRED') setStatus(await authService.status());
      setError(message);
      setPassword('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[100] flex items-center justify-center p-4" role="dialog" aria-modal="true" aria-label="Locked">
      <div className="absolute inset-0 bg-slate-900/60 backdrop-blur-md" />
      <form onSubmit={unlock} className="relative modal-panel max-w-sm p-6 space-y-5" noValidate>
        <div className="flex items-center gap-3">
          <div className="grid place-items-center w-11 h-11 rounded-lg bg-brand-50 text-brand-700">
            <Lock size={20} />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900">Locked</h2>
            <p className="text-xs text-slate-500">
              Your open work is kept. The screen also locks after {status.policy.idleMinutes} minutes without use.
            </p>
          </div>
        </div>
        <div className="panel py-3 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-sm font-bold text-slate-800 truncate">{status.user?.displayName}</p>
            <p className="text-2xs text-slate-500 truncate">{status.user?.username}</p>
          </div>
          {status.user && <span className="badge badge-neutral bg-white">{ROLE_LABELS[status.user.role]}</span>}
        </div>
        <div>
          <label htmlFor="unlock-pw" className="field-label">Password</label>
          <PasswordInput id="unlock-pw" value={password} onChange={setPassword} autoComplete="current-password" autoFocus />
        </div>
        <FormError message={error} />
        <button type="submit" className="btn btn-primary btn-lg w-full" disabled={busy || !password}>
          <ShieldCheck size={15} /> Unlock
        </button>
        <button type="button" className="btn btn-ghost btn-sm w-full" onClick={signOut}>
          Sign out and let someone else sign in
        </button>
      </form>
    </div>
  );
};
