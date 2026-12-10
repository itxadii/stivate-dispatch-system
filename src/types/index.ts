export interface ReportRecipient {
  id: string;
  name?: string;
  email: string;
  frequency: 'weekly' | 'daily' | 'both';
  enabled: boolean;
  notes?: string;
}

export interface EmailSettings {
  enabled: boolean;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  smtpPassword?: string;
  fromEmail: string;
  toEmail: string;
  autoSendDaily: boolean;
  autoSendTime: string;
  autoSendWeekly?: boolean;
  weeklySendDay?: number; // 0=Sunday, 1=Monday, etc. Default 1 (Monday)
  weeklySendTime?: string;
  lastReportSentDate?: string;
  lastWeeklyReportSentDate?: string;
  recipients?: ReportRecipient[];
}

export interface AppSettings {
  companyName: string;
  address: string;
  printer: string;
  barcodePrinter: string;
  backupFolder: string;
  databaseLocation: string;
  printsFolder: string;
  addressesList: string[];
  suppliersList: string[];
  scannersList: string[];
  verifiersList: string[];
  vehiclesList: string[];
  vehicleSizesList?: string[];
  /** Pasted pull lists must use one of these (checked case-insensitively). Empty list = not checked. */
  kitTypesList?: string[];
  workcellsList?: string[];
  defaultAddress: string;
  defaultSupplier: string;
  defaultScanner: string;
  defaultVerifier: string;
  defaultVehicleNo: string;
  defaultVehicleSize?: string;
  warehouseLocation?: string;
  lastCloudBackupTime?: number;
  lastHourlyCloudBackupTime?: number;
  emailSettings?: EmailSettings;
}

export interface Dispatch {
  id?: number;
  dc_no: string;
  date: string;
  vehicle_no: string;
  vehicle_size?: string;
  supplier_name: string;
  address: string;
  total_pallets: number;
  total_parts: number;
  particular?: string;
  scanning_by?: string;
  verify_by?: string;
  transaction_type?: string;
  created_by: string;
  completed_by?: string | null;
  last_edited_by?: string | null;
  area_code?: string | null;
  created_at?: string;
  status?: 'loading' | 'ready' | 'completed';
  is_empty_pallets?: boolean | number;
  total_pull_lists?: number;
  items?: DispatchItem[];
  /** Pallets per workcell area; null = not entered yet. workcell '' = pull lists without one. */
  workcell_pallets?: WorkcellPallets[];
}

export interface WorkcellPallets {
  workcell: string;
  pallets: number | null;
}

/** A row of the pallets-by-workcell summary (report and dashboard). */
export interface WorkcellSummaryRow {
  workcell: string;
  kind: 'workcell' | 'not_split' | 'empty_return';
  trucks: number;
  pull_lists: number;
  units: number;
  pallets: number;
  units_per_pallet: number | null;
}

export const DEFAULT_VEHICLE_SIZES = ['32 ft', '20 ft', '10 ft'];

export const getVehicleMaxPallets = (vehicleSize?: string): number => {
  if (!vehicleSize) return 16;
  const norm = vehicleSize.toLowerCase().trim();
  if (norm.includes('32')) return 16;
  if (norm.includes('20')) return 8;
  if (norm.includes('10')) return 2;
  const match = norm.match(/(\d+)/);
  if (match) {
    const ft = parseInt(match[1], 10);
    if (!isNaN(ft) && ft > 0) {
      if (ft >= 30) return 16;
      if (ft >= 20) return 8;
      if (ft >= 10) return 2;
      return Math.max(1, Math.round((ft / 32) * 16));
    }
  }
  return 16;
};

export interface DispatchItem {
  id?: number;
  dispatch_id?: number;
  pull_list_no: string;
  id_number?: string;
  kit_type?: string;
  workcell?: string;
  parts?: number;
}

export interface PullListMaster {
  pull_list_no: string;
  id_number: string;
  kit_type: string;
  workcell: string;
  parts: number;
  barcode: string;
}

export interface AuditLog {
  id: number;
  action: string;
  description: string;
  created_at: string;
}

export interface DashboardStats {
  todayDispatches: number;
  totalDispatches: number;
  totalPullLists: number;
  recentDispatches: Dispatch[];
  allDispatches?: Dispatch[];
  trendData: { date: string; count: number }[];
  supervisorShare: { name: string; count: number }[];
}

export interface DailyReport {
  date: string;
  dispatch_count: number;
  total_pallets: number;
  total_parts: number;
}

export interface MonthlyReport {
  month: string;
  dispatch_count: number;
  total_pallets: number;
  total_parts: number;
}

export interface VehicleReport {
  vehicle_no: string;
  dispatch_count: number;
  total_pallets: number;
  total_parts: number;
}

export interface SupplierReport {
  supplier_name: string;
  dispatch_count: number;
  total_pallets: number;
  total_parts: number;
}

export interface PipelineStats {
  loadingCount: number;
  readyCount: number;
  completedTodayCount: number;
  pendingPullLists: number;
  totalPullListsToday: number;
}

/* ------------------------------------------------------------------ */
/* Login & roles (desktop, offline)                                    */
/* ------------------------------------------------------------------ */

export type Role = 'operator' | 'shift_lead' | 'admin';

export const ROLE_LABELS: Record<Role, string> = {
  operator: 'Operator',
  shift_lead: 'Shift lead',
  admin: 'Admin',
};

export const ROLE_DESCRIPTIONS: Record<Role, string> = {
  operator: 'Scan, create and print dispatches',
  shift_lead: 'Also complete dispatches, edit recent completed ones, reports and exports',
  admin: 'Also manage users, settings, backups and updates',
};

const ROLE_RANK: Record<Role, number> = { operator: 1, shift_lead: 2, admin: 3 };
export const roleAtLeast = (role: Role | undefined | null, min: Role) => Boolean(role && ROLE_RANK[role] >= ROLE_RANK[min]);

export interface SessionUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  isOwner: boolean;
  mustChangePassword: boolean;
}

export interface AuthStatus {
  setupRequired: boolean;
  areaCode: string | null;
  areaName: string | null;
  deviceId: string | null;
  ownerUsername: string;
  user: SessionUser | null;
  locked: boolean;
  policy: { idleMinutes: number; maxFailedAttempts: number; lockoutMinutes: number; minPasswordLength: number };
}

export interface AppUser {
  id: number;
  username: string;
  displayName: string;
  role: Role;
  active: boolean;
  isOwner: boolean;
  mustChangePassword: boolean;
  lockedUntil: string | null;
  lastLoginAt: string | null;
  createdAt: string | null;
}
