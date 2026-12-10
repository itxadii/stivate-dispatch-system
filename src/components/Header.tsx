import React, { useEffect, useRef, useState } from 'react';
import { Database, Clock, WifiOff, Menu, ChevronDown, KeyRound, Lock, LogOut, MapPin } from 'lucide-react';
import { databaseService } from '../services/ipc';
import { useAuth } from '../auth/context';
import { ChangePasswordModal } from './auth/AuthScreens';
import { ROLE_LABELS } from '../types';

/** Signed-in user: name and role, with change password, lock and sign out. */
const UserMenu: React.FC = () => {
  const { status, signOut, lockNow } = useAuth();
  const [open, setOpen] = useState(false);
  const [changing, setChanging] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const user = status.user;

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);

  if (!user) return null;
  const initials = user.displayName
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-2 h-8 pl-1 pr-2 rounded-lg border bg-white transition-colors cursor-pointer whitespace-nowrap ${
          open ? 'border-brand ring-2 ring-brand-100' : 'border-slate-200 hover:bg-slate-50'
        }`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${user.displayName}, ${ROLE_LABELS[user.role]}. Account menu`}
        title={`${user.displayName} · ${ROLE_LABELS[user.role]}`}
      >
        <span className="w-6 h-6 rounded-md bg-brand-50 text-brand-700 text-2xs font-black grid place-items-center shrink-0">{initials}</span>
        <span className="hidden lg:inline text-xs font-bold text-slate-800 max-w-[9rem] truncate">{user.displayName}</span>
        <span className="hidden xl:inline-flex items-center h-5 px-1.5 rounded-md bg-slate-100 text-2xs font-bold text-slate-600">
          {ROLE_LABELS[user.role]}
        </span>
        <ChevronDown size={14} className={`text-slate-400 shrink-0 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div role="menu" className="absolute right-0 top-full mt-2 w-60 card p-1.5 z-40 shadow-lg">
          <div className="px-2.5 py-2 border-b border-slate-100 mb-1">
            <div className="text-sm font-bold text-slate-900 truncate">{user.displayName}</div>
            <div className="text-xs text-slate-500 truncate">{user.username}</div>
            <div className="text-2xs font-bold text-slate-600 mt-1">{ROLE_LABELS[user.role]}{user.isOwner ? ' · Owner' : ''}</div>
          </div>
          <button type="button" role="menuitem" className="btn btn-ghost btn-sm w-full justify-start" onClick={() => { setOpen(false); setChanging(true); }}>
            <KeyRound size={15} /> Change password
          </button>
          <button type="button" role="menuitem" className="btn btn-ghost btn-sm w-full justify-start" onClick={() => { setOpen(false); void lockNow(); }}>
            <Lock size={15} /> Lock screen
          </button>
          <button type="button" role="menuitem" className="btn btn-ghost btn-sm w-full justify-start text-rose-600" onClick={() => { setOpen(false); void signOut(); }}>
            <LogOut size={15} /> Sign out
          </button>
        </div>
      )}

      <ChangePasswordModal isOpen={changing} onClose={() => setChanging(false)} />
    </div>
  );
};

interface HeaderProps {
  title: string;
  companyName: string;
  onToggleMobileSidebar?: () => void;
}

export const Header: React.FC<HeaderProps> = ({
  title,
  companyName,
  onToggleMobileSidebar,
}) => {
  const { status } = useAuth();
  const [time, setTime] = useState<string>('');
  const [dbActive, setDbActive] = useState<boolean>(true);

  useEffect(() => {
    const updateTime = () => {
      const now = new Date();
      setTime(now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    };
    updateTime();
    const interval = setInterval(updateTime, 1000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    // The main process refuses reads while the screen is locked; don't report that as a database fault.
    if (status.locked) return;
    const checkDb = async () => {
      try {
        await databaseService.getDashboardStats();
        setDbActive(true);
      } catch (err) {
        console.error('Database diagnostic check failed:', err);
        setDbActive(false);
      }
    };
    checkDb();
    const interval = setInterval(checkDb, 5000);
    return () => clearInterval(interval);
  }, [status.locked]);

  return (
    <header className="bg-white border-b border-slate-200 h-16 px-3 sm:px-6 flex items-center justify-between select-none shrink-0 gap-2">
      <div className="flex items-center gap-2 sm:gap-4 min-w-0">
        {onToggleMobileSidebar && (
          <button
            onClick={onToggleMobileSidebar}
            className="md:hidden btn btn-ghost btn-icon"
            aria-label="Open Navigation"
          >
            <Menu size={22} />
          </button>
        )}
        <h2 className="text-lg font-bold text-slate-900 leading-tight whitespace-nowrap truncate">{title}</h2>
        <div className="h-4 w-px bg-slate-200 hidden sm:block flex-shrink-0" />
        <span className="text-sm text-slate-500 hidden md:inline whitespace-nowrap truncate">{companyName}</span>
      </div>

      <div className="flex items-center gap-2 sm:gap-3 flex-shrink-0">
        {/* Area this PC dispatches for: it is part of every DC number */}
        {status.areaCode && (
          <div
            className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-300 bg-white text-xs font-black text-slate-800 font-mono tracking-wider whitespace-nowrap"
            title={`Area ${status.areaCode}${status.areaName ? ` · ${status.areaName}` : ''}`}
          >
            <MapPin size={14} className="text-slate-400 flex-shrink-0" />
            {status.areaCode}
          </div>
        )}

        {/* Offline indicator */}
        <div className="flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 whitespace-nowrap">
          <WifiOff size={14} className="text-slate-400 flex-shrink-0" />
          <span className="hidden sm:inline">Local mode</span>
        </div>

        {/* DB Connected status symbol */}
        <div 
          className={`flex items-center gap-1.5 h-8 px-2.5 rounded-lg border text-xs font-bold whitespace-nowrap transition-colors ${
            dbActive
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
              : 'bg-rose-50 text-rose-700 border-rose-200 animate-pulse'
          }`}
          title={dbActive ? 'Database: Active' : 'Database: Disconnected'}
        >
          <Database size={14} className={dbActive ? 'text-emerald-500' : 'text-rose-500'} />
          <span className="hidden lg:inline">{dbActive ? 'Database online' : 'Database offline'}</span>
        </div>

        {/* Time */}
        <div className="hidden sm:flex items-center gap-1.5 h-8 px-2.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-bold text-slate-600 tabular-nums whitespace-nowrap">
          <Clock size={14} className="text-slate-400 flex-shrink-0" />
          <span>{time}</span>
        </div>

        <UserMenu />
      </div>
    </header>
  );
};
