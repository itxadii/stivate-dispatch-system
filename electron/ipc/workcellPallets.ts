/**
 * Pallets per workcell. A workcell is an area, and each pallet goes to one workcell area.
 * The loader records how many pallets go to each workcell on the truck; the truck's total
 * pallets is then their sum. See docs/WORKCELL_PALLETS_PLAN.md.
 *
 * Pull lists without a workcell (manual description lines) count as the "Other" workcell (''),
 * so a truck's pallets always add up.
 */

export interface WorkcellPalletRow {
  workcell: string;
  pallets: number;
}

export const OTHER_WORKCELL = '';
export const workcellLabel = (w: string) => (w ? w : 'Other');

const key = (w: unknown) => String(w ?? '').trim().toUpperCase();

/** Workcells on the truck, in first-seen order and first-seen spelling ('' = Other). */
export const workcellsOf = (items: { workcell?: string | null }[]): string[] => {
  const seen = new Map<string, string>();
  for (const it of items || []) {
    const w = String(it.workcell ?? '').trim();
    if (!seen.has(key(w))) seen.set(key(w), w);
  }
  return [...seen.values()];
};

/** Units (parts) per workcell key. */
export const unitsByWorkcell = (items: { workcell?: string | null; parts?: number | string | null }[]) => {
  const m = new Map<string, number>();
  for (const it of items || []) m.set(key(it.workcell), (m.get(key(it.workcell)) || 0) + (Number(it.parts) || 0));
  return m;
};

const toCount = (v: unknown, workcell: string): number | null => {
  if (v === null || v === undefined || v === '') return null; // not entered yet
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 999) {
    throw new Error(`VALIDATION: Pallets for ${workcellLabel(workcell)} must be a whole number from 0 to 999.`);
  }
  return n;
};

export interface PalletPlan {
  rows: WorkcellPalletRow[];
  /** Total pallets to store for the truck. */
  total: number;
  /** Every workcell on the truck has 1 or more pallets. */
  complete: boolean;
  /** Workcells still without a count (labels). */
  missing: string[];
}

/**
 * Works out the rows to store when a dispatch is saved.
 * - `provided` undefined: keep what was saved before (callers that don't send the split).
 * - Only workcells that are on the truck are kept; blank counts mean "not entered yet".
 * - A truck with one workcell and no count yet: all its pallets go to that workcell.
 * - When every workcell is counted, the total is their sum; until then the typed total stays.
 */
export const planWorkcellPallets = (opts: {
  items: { workcell?: string | null }[];
  provided?: { workcell?: string | null; pallets?: unknown }[];
  saved: { workcell?: string | null; pallets?: unknown }[];
  totalPallets: number;
  isEmptyReturn: boolean;
}): PalletPlan => {
  const total = Number(opts.totalPallets) || 0;
  const cells = workcellsOf(opts.items);
  if (opts.isEmptyReturn || cells.length === 0) return { rows: [], total, complete: true, missing: [] };

  const counts = new Map<string, number>();
  for (const r of opts.provided ?? opts.saved ?? []) {
    const n = toCount(r.pallets, String(r.workcell ?? ''));
    if (n !== null) counts.set(key(r.workcell), n);
  }

  const rows: WorkcellPalletRow[] = [];
  for (const c of cells) if (counts.has(key(c))) rows.push({ workcell: c, pallets: counts.get(key(c))! });
  if (cells.length === 1 && rows.length === 0 && total >= 1) rows.push({ workcell: cells[0], pallets: total });

  const complete = rows.length === cells.length && rows.every((r) => r.pallets >= 1);
  const missing = cells
    .filter((c) => !rows.some((r) => key(r.workcell) === key(c) && r.pallets >= 1))
    .map(workcellLabel);
  return { rows, total: complete ? rows.reduce((a, r) => a + r.pallets, 0) : total, complete, missing };
};

export type SplitKind = 'counted' | 'single' | 'none' | 'not_split' | 'empty_return';

/**
 * How a saved dispatch's pallets split by workcell, for reports. Nothing is estimated:
 * - counted: the loader's counts;
 * - single: one workcell on the truck, so all its pallets went there (exact, also for old dispatches);
 * - none: no workcell at all (description lines only), shown as Other;
 * - not_split: several workcells but no complete counts (dispatches from before tracking).
 */
export const splitForReport = (
  d: { total_pallets?: number | null; is_empty_pallets?: number | boolean | null },
  items: { workcell?: string | null }[],
  rows: { workcell: string; pallets: number }[],
): { kind: SplitKind; entries: WorkcellPalletRow[]; total: number; workcells: string[] } => {
  const total = Number(d.total_pallets) || 0;
  const cells = workcellsOf(items);
  if (d.is_empty_pallets) return { kind: 'empty_return', entries: [], total, workcells: cells };
  const counted = cells.length > 0 && cells.every((c) => rows.some((r) => key(r.workcell) === key(c) && r.pallets >= 1));
  if (counted) {
    const entries = cells.map((c) => ({ workcell: c, pallets: rows.find((r) => key(r.workcell) === key(c))!.pallets }));
    return { kind: 'counted', entries, total: entries.reduce((a, r) => a + r.pallets, 0), workcells: cells };
  }
  if (cells.length === 1) return { kind: 'single', entries: [{ workcell: cells[0], pallets: total }], total, workcells: cells };
  if (cells.length === 0) return { kind: 'none', entries: [{ workcell: OTHER_WORKCELL, pallets: total }], total, workcells: cells };
  return { kind: 'not_split', entries: [], total, workcells: cells };
};
