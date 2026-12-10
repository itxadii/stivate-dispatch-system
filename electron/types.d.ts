declare module 'better-sqlite3';

interface ElectronAPI {
  auth: {
    status: () => Promise<any>;
    setup: (input: any) => Promise<any>;
    login: (username: string, password: string) => Promise<any>;
    logout: () => Promise<any>;
    lock: () => Promise<any>;
    unlock: (password: string) => Promise<any>;
    touch: () => Promise<void>;
    changePassword: (currentPassword: string, newPassword: string) => Promise<any>;
    recoverOwner: (recoveryKey: string, newPassword: string) => Promise<any>;
    onChanged: (callback: (status: any) => void) => () => void;
  };
  users: {
    list: () => Promise<any[]>;
    create: (input: any) => Promise<any>;
    update: (id: number, changes: any) => Promise<any>;
    resetPassword: (id: number, temporaryPassword: string) => Promise<any>;
  };
  area: {
    rename: (areaName: string) => Promise<any>;
  };
  settings: {
    load: () => Promise<any>;
    save: (settings: any) => Promise<boolean>;
  };
  db: {
    saveDispatch: (dispatch: any, items: any[]) => Promise<any>;
    deleteDispatch: (id: number) => Promise<boolean>;
    getDispatch: (id: number) => Promise<any>;
    getAllDispatches: (status?: string | string[], limit?: number, offset?: number) => Promise<any[]>;
    searchDispatches: (query: string, status?: string | string[], limit?: number, offset?: number) => Promise<any[]>;
    searchPullList: (pullListNo: string) => Promise<any>;
    importMasterData: (rows: any[]) => Promise<boolean>;
    getDashboardStats: () => Promise<any>;
    getTrendData: (range: string) => Promise<any[]>;
    getWorkcellPallets: (startDate: string, endDate: string) => Promise<unknown[]>;
    getReports: (type: string, startDate?: string, endDate?: string, destination?: string) => Promise<any>;
    getPipelineStats: () => Promise<any>;
  };
  backup: {
    triggerBackup: () => Promise<{ success: boolean; message: string }>;
    uploadCloud: () => Promise<{ success: boolean; message: string }>;
    uploadLiveStateCloud: () => Promise<{ success: boolean; message: string }>;
    restoreBackup: (filePath?: string) => Promise<{ success: boolean; message: string }>;
    restoreCloudLatest: () => Promise<{ success: boolean; message: string }>;
    getBackupList: () => Promise<Array<{ name: string; path: string; size: string; date: string }>>;
  };
  print: {
    printChallan: (dispatch: any, items: any[]) => Promise<void>;
    printBarcodes: (items: any[], dispatch?: any) => Promise<void>;
    printCombinedDispatch: (dispatch: any, items: any[]) => Promise<void>;
    exportVehicleUtilizationReport: (options: any, data: any) => Promise<{ success: boolean; filePath: string; base64?: string }>;
  };
  email: {
    sendVehicleUtilizationReport: (options?: any) => Promise<{ success: boolean; message: string; messageId?: string; filePath?: string; sentCount?: number; recipientsList?: string[] }>;
    testSmtpConnection: (overrideSettings?: any) => Promise<{ success: boolean; message: string }>;
  };
  clipboard?: {
    write: (data: { text: string; html?: string }) => Promise<boolean>;
  };
  updater: {
    check: () => Promise<void>;
    download: () => Promise<void>;
    install: () => Promise<void>;
    getVersion: () => Promise<{ currentVersion: string }>;
  };
}

interface Window {
  electronAPI: ElectronAPI;
}
