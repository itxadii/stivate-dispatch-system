/**
 * Pallets per workcell on the dispatch page. Mirrors electron/ipc/workcellPallets.ts, which is
 * the authority on save. A workcell is an area; each pallet goes to one workcell area.
 */
import type { Dispatch, DispatchItem, WorkcellPallets } from '../types';

const key = (w: string | null | undefined) => String(w ?? '').trim().toUpperCase();

export const workcellLabel = (w: string) => (w ? w : 'Other');

/** Workcells on the truck, in first-seen order and spelling ('' = pull lists without one). */
export const workcellsOf = (items: DispatchItem[]): string[] => {
  const seen = new Map<string, string>();
  for (const it of items) {
    const w = String(it.workcell ?? '').trim();
    if (!seen.has(key(w))) seen.set(key(w), w);
  }
  return [...seen.values()];
};

export const unitsFor = (items: DispatchItem[], workcell: string) =>
  items.filter((i) => key(i.workcell) === key(workcell)).reduce((a, i) => a + (Number(i.parts) || 0), 0);

export const isCountComplete = (rows: WorkcellPallets[]) =>
  rows.length > 0 && rows.every((r) => r.pallets !== null && r.pallets >= 1);

export const missingWorkcells = (rows: WorkcellPallets[]) =>
  rows.filter((r) => r.pallets === null || r.pallets < 1).map((r) => workcellLabel(r.workcell));

/** Total pallets: the sum once every workcell is counted, otherwise the typed total stays. */
const withTotal = (d: Partial<Dispatch>, rows: WorkcellPallets[]): Partial<Dispatch> => ({
  ...d,
  workcell_pallets: rows,
  total_pallets: isCountComplete(rows) ? rows.reduce((a, r) => a + (r.pallets || 0), 0) : d.total_pallets,
});

/**
 * Keeps one row per workcell on the truck as pull lists are added or removed; counts already
 * entered are kept. A truck with a single workcell and nothing entered yet gets the whole total.
 */
export const reconcileWorkcellPallets = (d: Partial<Dispatch>, items: DispatchItem[]): Partial<Dispatch> => {
  if (d.is_empty_pallets) return d;
  const prev = d.workcell_pallets || [];
  const counts = new Map(prev.map((r) => [key(r.workcell), r.pallets]));
  const rows: WorkcellPallets[] = workcellsOf(items).map((w) => ({
    workcell: w,
    pallets: counts.has(key(w)) ? counts.get(key(w))! : null,
  }));
  if (rows.length === 1 && rows[0].pallets === null && prev.length === 0 && (d.total_pallets || 0) >= 1) {
    rows[0].pallets = d.total_pallets || null;
  }
  const same = rows.length === prev.length && rows.every((r, i) => r.workcell === prev[i].workcell && r.pallets === prev[i].pallets);
  return same ? d : withTotal(d, rows);
};

/** The loader typed a count for one workcell ('' clears it). */
export const setWorkcellPallets = (d: Partial<Dispatch>, workcell: string, value: string): Partial<Dispatch> => {
  const n = value.trim() === '' ? null : Math.max(0, Math.min(999, Math.floor(Number(value)) || 0));
  const rows = (d.workcell_pallets || []).map((r) => (key(r.workcell) === key(workcell) ? { ...r, pallets: n } : r));
  return withTotal(d, rows);
};
