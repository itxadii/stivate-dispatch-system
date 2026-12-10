import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, Users, KeyRound, ShieldCheck } from 'lucide-react';
import { parseIpcError, usersService } from '../../services/ipc';
import { ROLE_DESCRIPTIONS, ROLE_LABELS, type AppUser, type Role } from '../../types';
import { useAuth } from '../../auth/context';
import { Modal } from '../Modal';
import { CardHeader } from '../ui';

const ROLES: Role[] = ['operator', 'shift_lead', 'admin'];

const formatWhen = (iso: string | null) => {
  if (!iso) return 'Never';
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
};

/** A readable temporary password the admin can say out loud or write down. */
const suggestTemporaryPassword = () => {
  const words = ['Truck', 'Pallet', 'Dock', 'Crate', 'Route', 'Cargo', 'Bay', 'Load'];
  const w = words[Math.floor(Math.random() * words.length)];
  return `${w}-${Math.floor(1000 + Math.random() * 9000)}-${Math.random().toString(36).slice(2, 5)}`;
};

export const UsersManager: React.FC = () => {
  const { status } = useAuth();
  const [users, setUsers] = useState<AppUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [resetFor, setResetFor] = useState<AppUser | null>(null);

  const load = useCallback(async () => {
    try {
      setUsers(await usersService.list());
    } catch (err) {
      setError(parseIpcError(err).message);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    usersService
      .list()
      .then((list) => !cancelled && setUsers(list))
      .catch((err) => !cancelled && setError(parseIpcError(err).message));
    return () => {
      cancelled = true;
    };
  }, []);

  const update = async (u: AppUser, changes: { role?: Role; active?: boolean }) => {
    setError(null);
    setNotice(null);
    try {
      await usersService.update(u.id, changes);
      setNotice(`${u.displayName} updated.`);
      await load();
    } catch (err) {
      setError(parseIpcError(err).message);
    }
  };

  return (
    <section className="card overflow-hidden">
      <CardHeader
        icon={Users}
        title="Users on this PC"
        subtitle={`Everyone signs in with their own account. Accounts live on this PC (area ${status.areaCode}) and work offline.`}
        actions={
          <button className="btn btn-primary btn-sm" onClick={() => setAddOpen(true)}>
            <UserPlus size={14} /> Add user
          </button>
        }
      />
      {(error || notice) && (
        <div className="px-5 pt-4">
          {error && <div className="alert alert-danger py-2.5 text-xs font-bold" role="alert">{error}</div>}
          {notice && <div className="alert alert-success py-2.5 text-xs font-bold" role="status">{notice}</div>}
        </div>
      )}
      <div className="overflow-x-auto">
        <table className="table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Role</th>
              <th>Status</th>
              <th>Last sign-in</th>
              <th className="text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => {
              const isMe = u.id === status.user?.id;
              return (
                <tr key={u.id} className={u.active ? '' : 'opacity-60'}>
                  <td>
                    <div className="font-bold text-slate-800 flex items-center gap-1.5">
                      {u.displayName}
                      {u.isOwner && <span className="badge badge-brand"><ShieldCheck size={11} /> Owner</span>}
                      {isMe && <span className="badge badge-neutral">You</span>}
                    </div>
                    <div className="text-2xs text-slate-500 font-mono">{u.username}</div>
                  </td>
                  <td>
                    <select
                      className="input input-sm w-auto"
                      value={u.role}
                      disabled={u.isOwner}
                      onChange={(e) => update(u, { role: e.target.value as Role })}
                      aria-label={`Role for ${u.displayName}`}
                      title={u.isOwner ? 'The owner is always an admin' : ROLE_DESCRIPTIONS[u.role]}
                    >
                      {ROLES.map((r) => (
                        <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                      ))}
                    </select>
                  </td>
                  <td className="whitespace-nowrap">
                    {!u.active ? (
                      <span className="badge badge-neutral">Deactivated</span>
                    ) : u.lockedUntil ? (
                      <span className="badge badge-danger">Locked until {formatWhen(u.lockedUntil)}</span>
                    ) : u.mustChangePassword ? (
                      <span className="badge badge-warning">Temporary password</span>
                    ) : (
                      <span className="badge badge-success">Active</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-slate-600">{formatWhen(u.lastLoginAt)}</td>
                  <td className="whitespace-nowrap text-right">
                    <div className="inline-flex gap-1.5">
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => { setError(null); setNotice(null); setResetFor(u); }}
                        disabled={u.isOwner && !status.user?.isOwner}
                        title={u.isOwner && !status.user?.isOwner ? 'Only the owner can reset the owner password' : 'Set a temporary password'}
                      >
                        <KeyRound size={13} /> Reset password
                      </button>
                      {!u.isOwner && !isMe && (
                        <button className={`btn btn-sm ${u.active ? 'btn-danger-soft' : 'btn-secondary'}`} onClick={() => update(u, { active: !u.active })}>
                          {u.active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="px-5 py-4 border-t border-slate-100 grid gap-1.5 sm:grid-cols-3 text-2xs text-slate-500">
        {ROLES.map((r) => (
          <p key={r}><span className="font-bold text-slate-700">{ROLE_LABELS[r]}:</span> {ROLE_DESCRIPTIONS[r]}</p>
        ))}
      </div>

      <AddUserModal
        isOpen={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={async (u, temp) => {
          setAddOpen(false);
          setNotice(`${u.displayName} added. Temporary password: ${temp}. They choose their own at first sign-in.`);
          await load();
        }}
      />
      <ResetPasswordModal
        user={resetFor}
        onClose={() => setResetFor(null)}
        onDone={async (u, temp) => {
          setResetFor(null);
          setNotice(`New temporary password for ${u.displayName}: ${temp}. They choose their own at next sign-in.`);
          await load();
        }}
      />
    </section>
  );
};

const AddUserModal: React.FC<{ isOpen: boolean; onClose: () => void; onCreated: (u: AppUser, temp: string) => void }> = ({
  isOpen,
  onClose,
  onCreated,
}) => {
  const [displayName, setDisplayName] = useState('');
  const [username, setUsername] = useState('');
  const [role, setRole] = useState<Role>('operator');
  const [temp, setTemp] = useState(suggestTemporaryPassword);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    setDisplayName('');
    setUsername('');
    setRole('operator');
    setTemp(suggestTemporaryPassword());
    setError(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await usersService.create({ username, displayName, role, temporaryPassword: temp });
      onCreated(u, temp);
      reset();
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={() => { reset(); onClose(); }} title="Add user" maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div>
          <label htmlFor="nu-name" className="field-label">Name</label>
          <input id="nu-name" className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} autoFocus />
        </div>
        <div>
          <label htmlFor="nu-user" className="field-label">Username</label>
          <input
            id="nu-user"
            className="input font-mono"
            value={username}
            onChange={(e) => setUsername(e.target.value.toLowerCase().replace(/\s/g, ''))}
            placeholder="e.g. prasad or prasad@i3plindia.com"
            autoCapitalize="none"
            spellCheck={false}
          />
        </div>
        <div>
          <span className="field-label">Role</span>
          <div className="grid gap-2">
            {ROLES.map((r) => (
              <label
                key={r}
                className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                  role === r ? 'border-brand bg-brand-50' : 'border-slate-200 hover:bg-slate-50'
                }`}
              >
                <input type="radio" name="nu-role" className="mt-0.5 accent-brand-hover" checked={role === r} onChange={() => setRole(r)} />
                <span>
                  <span className="block text-sm font-bold text-slate-800">{ROLE_LABELS[r]}</span>
                  <span className="block text-2xs text-slate-500">{ROLE_DESCRIPTIONS[r]}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <label htmlFor="nu-temp" className="field-label">Temporary password</label>
          <div className="flex gap-2">
            <input id="nu-temp" className="input font-mono" value={temp} onChange={(e) => setTemp(e.target.value)} />
            <button type="button" className="btn btn-secondary" onClick={() => setTemp(suggestTemporaryPassword())}>New</button>
          </div>
          <p className="field-hint">Give this to the person. They must choose their own password when they first sign in.</p>
        </div>
        {error && <div className="alert alert-danger py-2.5 text-xs font-bold" role="alert">{error}</div>}
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={() => { reset(); onClose(); }}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add user'}</button>
        </div>
      </form>
    </Modal>
  );
};

const ResetPasswordModal: React.FC<{ user: AppUser | null; onClose: () => void; onDone: (u: AppUser, temp: string) => void }> = ({
  user,
  onClose,
  onDone,
}) => {
  const [temp, setTemp] = useState(suggestTemporaryPassword);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!user) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const u = await usersService.resetPassword(user.id, temp);
      onDone(u, temp);
      setTemp(suggestTemporaryPassword());
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={`Reset password for ${user.displayName}`} maxWidth="max-w-md">
      <form onSubmit={submit} className="space-y-4" noValidate>
        <p className="text-sm text-slate-600">
          This also clears a wrong-password lock. {user.displayName} must choose a new password at their next sign-in.
        </p>
        <div>
          <label htmlFor="rp-temp" className="field-label">Temporary password</label>
          <div className="flex gap-2">
            <input id="rp-temp" className="input font-mono" value={temp} onChange={(e) => setTemp(e.target.value)} autoFocus />
            <button type="button" className="btn btn-secondary" onClick={() => setTemp(suggestTemporaryPassword())}>New</button>
          </div>
        </div>
        {error && <div className="alert alert-danger py-2.5 text-xs font-bold" role="alert">{error}</div>}
        <div className="modal-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Set temporary password'}</button>
        </div>
      </form>
    </Modal>
  );
};
