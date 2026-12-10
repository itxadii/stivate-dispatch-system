import { useState, useEffect } from 'react';
import { Sidebar } from './components/Sidebar';
import { Header } from './components/Header';
import { Dashboard } from './pages/Dashboard';
import { NewDispatch } from './pages/NewDispatch';
import { DispatchHistory } from './pages/DispatchHistory';
import { DispatchPipeline } from './pages/DispatchPipeline';
import { Reports } from './pages/Reports';
import { Settings } from './pages/Settings';
import { authService, parseIpcError, settingsService } from './services/ipc';
import type { AppSettings, AuthStatus } from './types';
import { AuthProvider } from './auth/AuthProvider';
import { useAuth } from './auth/context';
import { SetupScreen, LoginScreen, ForcedPasswordChange, LockOverlay } from './components/auth/AuthScreens';
import './App.css';

/** Which pages need more than the operator role (the main process enforces the same). */
const TAB_MIN_ROLE = { reports: 'shift_lead', settings: 'admin' } as const;

function MainApp() {
  const { can } = useAuth();
  const [activeTab, setActiveTab] = useState<string>('dashboard');
  const [previousTab, setPreviousTab] = useState<string>('dashboard');
  const [editDispatchId, setEditDispatchId] = useState<number | null>(null);
  const [triggerNewDispatch, setTriggerNewDispatch] = useState<boolean>(false);
  
  const [settings, setSettings] = useState<AppSettings>({
    companyName: 'I3PL INDIA PVT LTD',
    address: 'Gat No. 1462/63, Dhoksangavi, Tal-Shirur, Dist-Pune, Maharashtra-412209\nContact Number : +918625866581\nE-mail : kitpulling.b-warehouse@i3plindia.com',
    printer: 'Default',
    barcodePrinter: 'Default',
    backupFolder: '',
    databaseLocation: '',
    printsFolder: '',
    addressesList: [],
    suppliersList: [],
    scannersList: [],
    verifiersList: [],
    vehiclesList: [],
    defaultAddress: '',
    defaultSupplier: '',
    defaultScanner: '',
    defaultVerifier: '',
    defaultVehicleNo: '',
  });

  const fetchSettings = async () => {
    try {
      const data = await settingsService.load();
      if (data) {
        setSettings(data);
      }
    } catch (e) {
      console.error('Failed to load settings in App:', e);
    }
  };

  useEffect(() => {
    fetchSettings();
  }, []);

  // Global keyboard shortcuts
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem('invoice_sidebar_collapsed') === 'true';
    } catch {
      return false;
    }
  });

  const handleToggleSidebarCollapse = () => {
    setIsSidebarCollapsed((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('invoice_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
  };

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Ctrl + B: Toggle Sidebar
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        handleToggleSidebarCollapse();
      }

      // Ctrl + N: New Dispatch
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setEditDispatchId(null);
        setActiveTab('pipeline');
        setTriggerNewDispatch(false);
        setTimeout(() => setTriggerNewDispatch(true), 0);
      }
      
      // Ctrl + H: Completed Dispatches
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        setActiveTab('completed');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  const handleEditDispatch = (id: number) => {
    setEditDispatchId(id);
    setPreviousTab(activeTab);
    setActiveTab('new-dispatch');
  };

  const handleClearEditId = () => {
    setEditDispatchId(null);
  };

  // Tab Title helper
  const getTabTitle = () => {
    switch (activeTab) {
      case 'dashboard':
        return 'Dashboard';
      case 'new-dispatch':
        return editDispatchId ? 'Edit dispatch' : 'New dispatch';
      case 'pipeline':
        return 'Dispatch pipeline';
      case 'completed':
        return 'Completed dispatches';
      case 'reports':
        return 'Reports';
      case 'settings':
        return 'Settings';
      default:
        return 'Warehouse System';
    }
  };

  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState<boolean>(false);

  // Never leave someone on a page their role can't open (e.g. after an admin changes their role).
  const minRole = TAB_MIN_ROLE[activeTab as keyof typeof TAB_MIN_ROLE];
  useEffect(() => {
    if (minRole && !can(minRole)) setActiveTab('dashboard');
  }, [minRole, can]);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-100 font-sans relative">
      {/* Desktop Sidebar */}
      <div className="hidden md:flex h-full">
        <Sidebar
          activeTab={activeTab}
          setActiveTab={(tab) => {
            if (tab !== 'new-dispatch') {
              setEditDispatchId(null);
            }
            setPreviousTab(activeTab);
            setActiveTab(tab);
          }}
          isCollapsed={isSidebarCollapsed}
          onToggleCollapse={handleToggleSidebarCollapse}
        />
      </div>

      {/* Mobile Drawer Backdrop & Sidebar */}
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden">
          <div 
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs transition-opacity"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
          <div className="relative flex-1 max-w-xs w-full bg-white h-full z-50 shadow-2xl">
            <Sidebar
              activeTab={activeTab}
              setActiveTab={(tab) => {
                if (tab !== 'new-dispatch') {
                  setEditDispatchId(null);
                }
                setPreviousTab(activeTab);
                setActiveTab(tab);
                setIsMobileSidebarOpen(false);
              }}
              onCloseMobile={() => setIsMobileSidebarOpen(false)}
            />
          </div>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col h-full overflow-hidden min-w-0">
        {/* Header */}
        <Header 
          title={getTabTitle()} 
          companyName={settings.companyName} 
          onToggleMobileSidebar={() => setIsMobileSidebarOpen(!isMobileSidebarOpen)}
        />

        {/* Content Body */}
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          {activeTab === 'dashboard' && (
            <Dashboard 
              setActiveTab={(tab) => {
                setPreviousTab(activeTab);
                setActiveTab(tab);
              }} 
              onEditDispatch={handleEditDispatch} 
            />
          )}
          {activeTab === 'new-dispatch' && (
            <NewDispatch
              editId={editDispatchId}
              onClearEditId={handleClearEditId}
              setActiveTab={(tab) => {
                setPreviousTab(activeTab);
                setActiveTab(tab);
              }}
              previousTab={previousTab}
            />
          )}
          {activeTab === 'pipeline' && (
            <DispatchPipeline
              onEditDispatch={handleEditDispatch}
              triggerNewDispatch={triggerNewDispatch}
              onNewDispatchTriggered={() => setTriggerNewDispatch(false)}
            />
          )}
          {activeTab === 'completed' && (
            <DispatchHistory onEditDispatch={handleEditDispatch} />
          )}
          {activeTab === 'reports' && (
            <Reports />
          )}
          {activeTab === 'settings' && (
            <Settings onSettingsSaved={fetchSettings} />
          )}
        </main>
      </div>
    </div>
  );
}

/** Decides what to show: first-run setup, sign-in, forced password change, or the app (with the lock on top). */
function AuthGate() {
  const { status, setStatus } = useAuth();
  if (status.setupRequired) return <SetupScreen status={status} onDone={setStatus} />;
  if (!status.user) return <LoginScreen status={status} onSignedIn={setStatus} />;
  if (status.user.mustChangePassword) return <ForcedPasswordChange />;
  return (
    <>
      {/* Keyed by user: a different person signing in starts with a fresh app state. */}
      <MainApp key={status.user.id} />
      {status.locked && <LockOverlay />}
    </>
  );
}

function App() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    authService.status().then(setStatus).catch((e) => setError(parseIpcError(e).message));
  }, []);

  if (error) {
    return (
      <div className="h-screen grid place-items-center p-6">
        <div className="alert alert-danger max-w-md text-sm">The app could not start: {error}</div>
      </div>
    );
  }
  if (!status) return <div className="h-screen grid place-items-center text-sm text-slate-500">Starting…</div>;

  return (
    <AuthProvider initial={status}>
      <AuthGate />
    </AuthProvider>
  );
}

export default App;
