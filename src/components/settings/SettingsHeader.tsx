import React, { useState } from 'react';
import { MapPin, Pencil, Check, X } from 'lucide-react';
import { CardHeader, MetaField } from '../ui';
import { useAuth } from '../../auth/context';
import { parseIpcError, usersService } from '../../services/ipc';

/**
 * Top of the admin Settings page: the area this PC dispatches for.
 * The area code is part of every DC number, so it is fixed after setup; only the display name can change.
 */
export const SettingsHeader: React.FC = () => {
  const { status, setStatus } = useAuth();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(status.areaName || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      setStatus(await usersService.renameArea(name));
      setEditing(false);
    } catch (err) {
      setError(parseIpcError(err).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="card">
      <CardHeader
        icon={MapPin}
        title="Area"
        subtitle="Every DC number made on this PC starts with the area code. It is set once, during setup, and cannot be changed."
      />
      <div className="p-5 grid grid-cols-1 sm:grid-cols-3 gap-5 items-start">
        <MetaField label="Area code">
          <span className="font-mono text-lg font-black tracking-wider text-slate-900">{status.areaCode}</span>
        </MetaField>

        <MetaField label="Area name">
          {editing ? (
            <form onSubmit={save} className="flex items-center gap-1.5">
              <input
                className="input h-8 text-sm"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={60}
                autoFocus
                aria-label="Area name"
              />
              <button type="submit" className="btn btn-primary btn-sm btn-icon" disabled={saving || !name.trim()} aria-label="Save area name">
                <Check size={14} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm btn-icon"
                onClick={() => {
                  setEditing(false);
                  setName(status.areaName || '');
                  setError(null);
                }}
                aria-label="Cancel"
              >
                <X size={14} />
              </button>
            </form>
          ) : (
            <span className="flex items-center gap-2">
              <span className="text-sm font-bold text-slate-900">{status.areaName || '—'}</span>
              <button type="button" className="btn btn-ghost btn-sm btn-icon" onClick={() => setEditing(true)} aria-label="Rename area">
                <Pencil size={13} />
              </button>
            </span>
          )}
          {error && <span className="block text-xs font-bold text-rose-600 mt-1">{error}</span>}
        </MetaField>

        <MetaField label="Device ID">
          <span className="font-mono text-xs text-slate-500 break-all">{status.deviceId}</span>
        </MetaField>
      </div>
    </div>
  );
};
