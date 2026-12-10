import { app, BrowserWindow, ipcMain, clipboard } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { loadSettings, saveSettings } from './ipc/settings';
import {
  saveDispatch,
  deleteDispatch,
  getDispatch,
  getAllDispatches,
  searchDispatches,
  searchPullList,
  importMasterData,
  getDashboardStats,
  getReportsData,
  getTrendData,
  getWorkcellPalletSummary,
  getDb,
  getPipelineStats,
  getDispatchStatus
} from './ipc/database';
import * as auth from './ipc/auth';
import type { Role } from './ipc/auth';
import {
  backupDatabase,
  uploadBackupToCloud,
  uploadLiveStateBackup,
  restoreFromCloudLatest,
  checkAndRunPeriodicBackup,
  shouldRun3DayBackup,
  shouldRunHourlyBackup,
  restoreDatabase,
  getBackupList
} from './ipc/backup';
import { printChallan, printBarcodes, printCombinedDispatch, exportVehicleUtilizationReport } from './ipc/printer';
import { sendVehicleUtilizationReportEmail, testSmtpConnection, checkAndRunPeriodicEmailReport } from './ipc/email';
import { checkForUpdates, downloadUpdate, installUpdate, getUpdateInfo, initUpdater } from './updater';

let mainWindow: BrowserWindow | null = null;
// Database indexing initialized

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 850,
    title: 'I3PL Dispatch Invoice System',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  initUpdater(mainWindow);

  // Load React app
  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    // Open devtools in development
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }

  // Trigger auto backup on close if 3-day archive or hourly backup is due
  let isBackingUpAndQuitting = false;
  mainWindow.on('close', (e) => {
    if (shouldRun3DayBackup() || shouldRunHourlyBackup()) {
      if (isBackingUpAndQuitting) return;

      // Prevent default exit to complete the pending backup
      e.preventDefault();
      isBackingUpAndQuitting = true;

      console.log('App closing: Backup is due. Running auto backup before exit...');

      if (mainWindow) {
        mainWindow.hide();
      }

      (async () => {
        try {
          await checkAndRunPeriodicBackup();
        } catch (err) {
          console.error('Auto backup on close failed:', err);
        } finally {
          if (mainWindow) {
            mainWindow.destroy();
          }
        }
      })();
    } else {
      console.log('App closing: Backups are up to date, exiting immediately without creating backup.');
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  // Initialize Database once on startup to verify setup
  try {
    const db = getDb();
    console.log('SQLite database initialized successfully.');

    // Check for seed flag to seed 1L records
    const seedFlagPath = path.join(process.cwd(), 'run_seed.flag');
    if (fs.existsSync(seedFlagPath)) {
      console.log('Seeding flag found. Generating test database records (300k+ rows)...');

      // Seed master pull lists (1,000,000 records / 10 Lakhs)
      const insertMaster = db.prepare(`
        INSERT OR REPLACE INTO pull_list_master (pull_list_no, id_number, kit_type, workcell, parts, barcode)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      const insertDispatch = db.prepare(`
        INSERT OR REPLACE INTO dispatches (dc_no, date, vehicle_no, supplier_name, address, total_pallets, total_parts, created_by, particular)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      const insertDispatchItem = db.prepare(`
        INSERT OR REPLACE INTO dispatch_items (dispatch_id, pull_list_no, id_number, kit_type, workcell, parts)
        VALUES (?, ?, ?, ?, ?, ?)
      `);

      // 1. Insert 10 Lakhs pull list master items
      db.transaction(() => {
        for (let i = 1; i <= 1000000; i++) {
          const pullListNo = `PL-${String(i).padStart(7, '0')}`;
          const idNo = `ID-${String(Math.floor(i / 10) + 1).padStart(7, '0')}`;
          const kitType = `KIT-${['A', 'B', 'C', 'D'][i % 4]}`;
          const workcell = `CELL-${['X', 'Y', 'Z', 'W'][i % 4]}`;
          const parts = (i % 50) + 1;
          insertMaster.run(pullListNo, idNo, kitType, workcell, parts, pullListNo);
        }
      })();
      console.log('Successfully seeded 10 Lakhs pull list master records.');

      // 2. Insert 100,000 dispatches with 10 items each (1,000,000 items total)
      db.transaction(() => {
        const startDate = new Date();
        for (let d = 1; d <= 100000; d++) {
          const dateOffset = Math.floor(d / 1000); // spread across 100 days
          const date = new Date(startDate.getTime() - dateOffset * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
          const dcNo = `DC-${date.replace(/-/g, '')}-${String(d).padStart(6, '0')}`;
          const vehicleNo = `MH-12-QW-${String(1000 + (d % 9000))}`;
          const supplierName = ['MAHADEV', 'I3PL', 'SUPERVISOR_A', 'SUPERVISOR_B'][d % 4];
          const address = 'JABIL CURCUIT INDIA PVT LTD (EHTP UNIT)\nPLOT NO-B-26, Ranjangaon MIDC';
          const totalPallets = (d % 5) + 1;
          const totalParts = 500;

          const res = insertDispatch.run(dcNo, date, vehicleNo, supplierName, address, totalPallets, totalParts, 'Operator', 'AS PER LIST');
          const dispatchId = res.lastInsertRowid;

          for (let itemIdx = 1; itemIdx <= 10; itemIdx++) {
            const plIndex = ((d * 10 + itemIdx) % 1000000) + 1;
            const pullListNo = `PL-${String(plIndex).padStart(7, '0')}`;
            const idNo = `ID-${String(Math.floor(plIndex / 10) + 1).padStart(7, '0')}`;
            const kitType = `KIT-${['A', 'B', 'C', 'D'][plIndex % 4]}`;
            const workcell = `CELL-${['X', 'Y', 'Z', 'W'][plIndex % 4]}`;
            const parts = (plIndex % 50) + 1;
            insertDispatchItem.run(dispatchId, pullListNo, idNo, kitType, workcell, parts);
          }
        }
      })();
      console.log('Successfully seeded 100,000 dispatches & 1,000,000 dispatch items!');

      try {
        fs.unlinkSync(seedFlagPath);
        console.log('Database seeding complete. Flag file removed.');
      } catch (e) {
        console.error('Failed to delete seed flag:', e);
      }
    }
  } catch (err) {
    console.error('Failed to initialize database or run seed on startup:', err);
  }

  // Initiate periodic backup and automated email report checks
  checkAndRunPeriodicBackup();
  checkAndRunPeriodicEmailReport();
  setInterval(() => {
    checkAndRunPeriodicBackup();
    checkAndRunPeriodicEmailReport();
  }, 15 * 60 * 1000);

  // Every IPC handler checks the signed-in user's role in this process, so the
  // screens cannot bypass it. See docs/AREA_CODE_AND_LOGIN_PLAN.md §5.2.
  auth.initAuth();
  const handle = (channel: string, minRole: Role | null, fn: (event: any, ...args: any[]) => any) => {
    ipcMain.handle(channel, (event, ...args) => {
      if (minRole) auth.requireRole(minRole);
      return fn(event, ...args);
    });
  };

  // Sign-in, setup and lock (no role needed; they manage the session itself)
  ipcMain.handle('auth:status', () => auth.getStatus());
  ipcMain.handle('auth:setup', (_, input) => auth.setup(input));
  ipcMain.handle('auth:login', (_, username, password) => auth.login(username, password));
  ipcMain.handle('auth:logout', () => auth.logout());
  ipcMain.handle('auth:lock', () => auth.lock());
  ipcMain.handle('auth:unlock', (_, password) => auth.unlock(password));
  ipcMain.handle('auth:touch', () => auth.touch());
  ipcMain.handle('auth:changePassword', (_, currentPassword, newPassword) => auth.changeOwnPassword(currentPassword, newPassword));
  ipcMain.handle('auth:recoverOwner', (_, recoveryKey, newPassword) => auth.recoverOwner(recoveryKey, newPassword));

  // User management (each function checks for admin itself)
  handle('users:list', 'admin', () => auth.listUsers());
  ipcMain.handle('users:create', (_, input) => auth.createUser(input));
  ipcMain.handle('users:update', (_, id, changes) => auth.updateUser(id, changes));
  ipcMain.handle('users:resetPassword', (_, id, temporaryPassword) => auth.resetPassword(id, temporaryPassword));
  ipcMain.handle('area:rename', (_, areaName) => auth.updateAreaName(areaName));

  // Tell the window when the session locks after inactivity.
  setInterval(() => {
    if (auth.checkIdle() && mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('auth:changed', auth.getStatus());
    }
  }, 30 * 1000);

  // Register IPC handlers
  handle('settings:load', 'operator', () => {
    const settings = loadSettings();
    if (auth.hasRole('admin')) return settings;
    // Non-admins never receive the SMTP password.
    return settings.emailSettings ? { ...settings, emailSettings: { ...settings.emailSettings, smtpPassword: '' } } : settings;
  });

  handle('settings:save', 'admin', (_, settings) => {
    return saveSettings(settings);
  });

  // Operators create and edit open dispatches. Completing a dispatch, or changing one
  // that is already completed, needs a shift lead or admin.
  ipcMain.handle('db:saveDispatch', (_, dispatch, items) => {
    const user = auth.requireRole('operator');
    const current = getDispatchStatus(dispatch?.id, dispatch?.dc_no);
    const completing = dispatch?.status === 'completed' && current !== 'completed';
    if (current === 'completed' || completing) auth.requireRole('shift_lead');
    return saveDispatch(dispatch, items, user.displayName);
  });

  handle('db:deleteDispatch', 'shift_lead', (_, id) => {
    return deleteDispatch(id);
  });

  handle('db:getDispatch', 'operator', (_, id) => {
    return getDispatch(id);
  });

  handle('db:getAllDispatches', 'operator', (_, status, limit, offset) => {
    return getAllDispatches(status, limit, offset);
  });

  handle('db:searchDispatches', 'operator', (_, query, status, limit, offset) => {
    return searchDispatches(query, status, limit, offset);
  });

  handle('db:searchPullList', 'operator', (_, pullListNo) => {
    return searchPullList(pullListNo);
  });

  handle('db:importMasterData', 'admin', (_, rows) => {
    return importMasterData(rows);
  });

  handle('db:getDashboardStats', 'operator', () => {
    return getDashboardStats();
  });

  handle('db:getWorkcellPallets', 'operator', (_, startDate: string, endDate: string) => {
    return getWorkcellPalletSummary(String(startDate), String(endDate));
  });

  handle('db:getTrendData', 'operator', (_, range) => {
    return getTrendData(range);
  });

  handle('db:getReports', 'shift_lead', (_, type, startDate, endDate, destination) => {
    return getReportsData(type, startDate, endDate, destination);
  });

  handle('backup:trigger', 'admin', () => {
    return backupDatabase();
  });

  handle('backup:uploadCloud', 'admin', () => {
    return uploadBackupToCloud();
  });

  handle('backup:uploadLiveStateCloud', 'admin', () => {
    return uploadLiveStateBackup();
  });

  handle('backup:restore', 'admin', (_, filePath) => {
    return restoreDatabase(filePath);
  });

  handle('backup:restoreCloudLatest', 'admin', () => {
    return restoreFromCloudLatest();
  });

  handle('backup:list', 'admin', () => {
    return getBackupList();
  });

  handle('print:challan', 'operator', (_, dispatch, items) => {
    return printChallan(dispatch, items);
  });

  handle('print:barcodes', 'operator', (_, items, dispatch) => {
    return printBarcodes(items, dispatch);
  });

  handle('print:combined', 'operator', (_, dispatch, items) => {
    return printCombinedDispatch(dispatch, items);
  });

  handle('print:exportVehicleUtilizationReport', 'shift_lead', (_, options, data) => {
    return exportVehicleUtilizationReport(options, data);
  });

  // Automated Email Reports IPC handlers
  handle('email:sendVehicleUtilizationReport', 'shift_lead', (_, options) => {
    return sendVehicleUtilizationReportEmail(options);
  });

  handle('email:testSmtpConnection', 'admin', (_, overrideSettings) => {
    return testSmtpConnection(overrideSettings);
  });

  // Updater IPC handlers
  handle('updater:check', 'admin', () => {
    return checkForUpdates();
  });

  handle('updater:download', 'admin', () => {
    return downloadUpdate();
  });

  handle('updater:install', 'admin', () => {
    return installUpdate();
  });

  handle('updater:getVersion', null, () => {
    return getUpdateInfo();
  });

  handle('db:getPipelineStats', 'operator', () => {
    return getPipelineStats();
  });

  handle('clipboard:write', 'operator', (_, { text, html }: { text: string; html?: string }) => {
    clipboard.write({ text, html });
    return true;
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
