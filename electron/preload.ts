import { contextBridge, ipcRenderer } from 'electron';

contextBridge.exposeInMainWorld('electronAPI', {
  auth: {
    status: () => ipcRenderer.invoke('auth:status'),
    setup: (input: any) => ipcRenderer.invoke('auth:setup', input),
    login: (username: string, password: string) => ipcRenderer.invoke('auth:login', username, password),
    logout: () => ipcRenderer.invoke('auth:logout'),
    lock: () => ipcRenderer.invoke('auth:lock'),
    unlock: (password: string) => ipcRenderer.invoke('auth:unlock', password),
    touch: () => ipcRenderer.invoke('auth:touch'),
    changePassword: (currentPassword: string, newPassword: string) =>
      ipcRenderer.invoke('auth:changePassword', currentPassword, newPassword),
    recoverOwner: (recoveryKey: string, newPassword: string) => ipcRenderer.invoke('auth:recoverOwner', recoveryKey, newPassword),
    onChanged: (callback: (status: any) => void) => {
      const subscription = (_event: any, status: any) => callback(status);
      ipcRenderer.on('auth:changed', subscription);
      return () => {
        ipcRenderer.removeListener('auth:changed', subscription);
      };
    },
  },
  users: {
    list: () => ipcRenderer.invoke('users:list'),
    create: (input: any) => ipcRenderer.invoke('users:create', input),
    update: (id: number, changes: any) => ipcRenderer.invoke('users:update', id, changes),
    resetPassword: (id: number, temporaryPassword: string) => ipcRenderer.invoke('users:resetPassword', id, temporaryPassword),
  },
  area: {
    rename: (areaName: string) => ipcRenderer.invoke('area:rename', areaName),
  },
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
    save: (settings: any) => ipcRenderer.invoke('settings:save', settings),
  },
  db: {
    saveDispatch: (dispatch: any, items: any[]) => ipcRenderer.invoke('db:saveDispatch', dispatch, items),
    deleteDispatch: (id: number) => ipcRenderer.invoke('db:deleteDispatch', id),
    getDispatch: (id: number) => ipcRenderer.invoke('db:getDispatch', id),
    getAllDispatches: (status?: string | string[], limit?: number, offset?: number) => ipcRenderer.invoke('db:getAllDispatches', status, limit, offset),
    searchDispatches: (query: string, status?: string | string[], limit?: number, offset?: number) => ipcRenderer.invoke('db:searchDispatches', query, status, limit, offset),
    searchPullList: (pullListNo: string) => ipcRenderer.invoke('db:searchPullList', pullListNo),
    importMasterData: (rows: any[]) => ipcRenderer.invoke('db:importMasterData', rows),
    getDashboardStats: () => ipcRenderer.invoke('db:getDashboardStats'),
    getTrendData: (range: string) => ipcRenderer.invoke('db:getTrendData', range),
    getWorkcellPallets: (startDate: string, endDate: string) => ipcRenderer.invoke('db:getWorkcellPallets', startDate, endDate),
    getReports: (type: string, startDate?: string, endDate?: string, destination?: string) => 
      ipcRenderer.invoke('db:getReports', type, startDate, endDate, destination),
    getPipelineStats: () => ipcRenderer.invoke('db:getPipelineStats'),
  },
  backup: {
    triggerBackup: () => ipcRenderer.invoke('backup:trigger'),
    uploadCloud: () => ipcRenderer.invoke('backup:uploadCloud'),
    uploadLiveStateCloud: () => ipcRenderer.invoke('backup:uploadLiveStateCloud'),
    restoreBackup: (filePath?: string) => ipcRenderer.invoke('backup:restore', filePath),
    restoreCloudLatest: () => ipcRenderer.invoke('backup:restoreCloudLatest'),
    getBackupList: () => ipcRenderer.invoke('backup:list'),
  },
  print: {
    printChallan: (dispatch: any, items: any[]) => ipcRenderer.invoke('print:challan', dispatch, items),
    printBarcodes: (items: any[], dispatch?: any) => ipcRenderer.invoke('print:barcodes', items, dispatch),
    printCombinedDispatch: (dispatch: any, items: any[]) => ipcRenderer.invoke('print:combined', dispatch, items),
    exportVehicleUtilizationReport: (options: any, data: any) => ipcRenderer.invoke('print:exportVehicleUtilizationReport', options, data),
  },
  email: {
    sendVehicleUtilizationReport: (options?: any) => ipcRenderer.invoke('email:sendVehicleUtilizationReport', options),
    testSmtpConnection: (overrideSettings?: any) => ipcRenderer.invoke('email:testSmtpConnection', overrideSettings),
  },
  clipboard: {
    write: (data: { text: string; html?: string }) => ipcRenderer.invoke('clipboard:write', data),
  },
  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    getVersion: () => ipcRenderer.invoke('updater:getVersion'),
    onStatus: (callback: (value: any) => void) => {
      const subscription = (_event: any, value: any) => callback(value);
      ipcRenderer.on('updater:status', subscription);
      return () => {
        ipcRenderer.removeListener('updater:status', subscription);
      };
    }
  }
});
