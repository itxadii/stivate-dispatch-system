/**
 * Admin-managed pick-lists (vehicles, kit types, workcells). Matching ignores case and spaces at
 * the ends. The main process applies the same rules on save; these helpers keep the form honest.
 */
const norm = (v: string | null | undefined) => String(v || '').trim().toUpperCase();

/** The supervisor on a new DC: the signed-in person's name in capitals (the main process sets the same). */
export const supervisorName = (displayName: string | null | undefined) => norm(displayName);

/** The list's own spelling of `value`, or null when it isn't on the list. */
export const findInList = (list: string[] | undefined, value: string | null | undefined): string | null =>
  (norm(value) && (list || []).find((v) => norm(v) === norm(value))) || null;

export type ListCheck = { ok: true; value: string } | { ok: false; problem: string };

/**
 * Checks one pasted value against a list. Blank is allowed; an empty list means "not checked".
 * On success returns the list's spelling, so "kanban" is stored as "KanBan".
 */
export const checkListed = (label: string, list: string[] | undefined, value: string | null | undefined): ListCheck => {
  const raw = String(value || '').trim();
  if (!raw || !(list || []).length) return { ok: true, value: raw };
  const match = findInList(list, raw);
  if (match) return { ok: true, value: match };
  return { ok: false, problem: `${label} "${raw}" is not in the list (${(list || []).join(', ')})` };
};
