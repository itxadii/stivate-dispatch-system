# Pallets per workcell: plan

**Goal:** know how many pallets went to each workcell area, alongside the units already recorded per pull list.

**Status:** built on `dev` (desktop and central API); desktop not released; API deployed to AWS dev only · **Date:** 2026-12-11 · **Related:** [area code and login](AREA_CODE_AND_LOGIN_PLAN.md), [central system plan](MULTI_WAREHOUSE_ONLINE_PLAN.md), [implementation log](IMPLEMENTATION_LOG.md)

---

## 1. The problem

| What | Recorded today | Where |
|---|---|---|
| Units | Per pull list, from the pasted email line (`<ID> <pull list> <kit type> <workcell> <units>`) | `dispatch_items.parts` |
| Workcell | Per pull list, from the same line (checked against the list in Settings) | `dispatch_items.workcell` |
| Pallets | **One total for the whole truck** | `dispatches.total_pallets` |

A workcell is an **area**, and a pallet goes to one workcell area. When a truck carries pull lists for two or three workcells, the app knows the units per workcell but not how the truck's pallets split between them.

**Constraints:**
- There is no "units per pallet" master, and there won't be one for now.
- Units can't be turned into pallets by calculation. A pallet of KanBan bins and a pallet of BoxBuild units hold very different numbers.

## 2. The solution: record the split when the truck is loaded

Nobody calculates anything. The person loading the truck sees each workcell's pallets, so they enter **how many pallets per workcell** instead of one total. The app already knows which workcells are on the truck from the pasted pull lists, so it lists them; the loader only types the numbers.

```
Pallets by workcell                      Units   Pallets
  B26-MELLANOX                             136   [ 3 ]
  B1800-MELLANOX                            17   [ 1 ]
  MELLANOX-B1600                             5   [ 1 ]
                                          ----   -----
  Total                                    158     5   ← total pallets (filled in by the app)
```

**Rules:**
- One row per workcell found in the pasted pull lists. When a workcell's last pull list is removed, its row disappears.
- Pull lists without a workcell (manual description lines) go into an **Other** row.
- **Total pallets is the sum** and can't be typed any more. The challan, vehicle utilization and fleet reports keep working unchanged.
- **Mark ready** and **Complete** are blocked until every row has a count of 1 or more. Editing a dispatch that is already completed is not blocked, so older trucks stay editable.
- If the truck has only **one** workcell, its row is filled with the total automatically. Most trucks then need nothing extra.
- Empty-pallet return trips keep the single total, as today.
- The counts can be typed as soon as the pull lists are pasted, or later at the truck: the box is on the dispatch page for as long as the dispatch is open.

## 3. Past dispatches

There's no estimating and no guessing:
- A past truck that carried **one workcell**: all its pallets went to that workcell. That's exact, and reports count it.
- A past truck that carried **several workcells**: the split is unknown. Reports show those pallets as **"not split (before tracking)"**, with the workcells involved, so totals still add up.

## 4. Reports

- **Pallets and units by workcell** for a day, week or month, with the destination filter. This answers "how many pallets went to B26-MELLANOX this month".
- **Units per pallet by workcell**, worked out from the counts. After a few weeks this gives the "units per pallet" figures **without anyone building a master**. It could later pre-fill the pallet boxes as a suggestion, if you want that.
- The Loading summary (screen and Excel) has one row per workcell with its real pallets. A past truck with several workcells is one row with its total, and the REMARK column says "Pallets not split by workcell (before tracking)".
- A dashboard card: pallets by workcell over the last 7 days.

## 5. Data

- New table `dispatch_workcell_pallets (dispatch_id, workcell, pallets)`. It's saved in the same transaction as the dispatch, and the main process checks it:
  - only workcells that appear in the dispatch's pull lists are kept (the pull lists themselves are checked against the Settings list);
  - a count is a whole number from 0 to 999;
  - once every workcell is counted, the total is their sum.
- Central system (when the desktop syncs): the same table in Neon (migration `0001_workcell_pallets`), and optional `workcellPallets: [{ workcell, pallets }]` in the dispatch payload. Sync pull returns the counts. An update without the field keeps the saved counts, so older clients don't wipe them.

## 6. Later option: pallet labels

If typing counts proves error-prone, a stronger version is to print a **pallet label** per pallet (DC number, workcell, "pallet 2 of 3"), and have the loader scan each label onto the truck. Counts per workcell and the total then come from scans. It costs label printing and a scan per pallet, so start with typed counts and switch only if needed.

## 7. Decisions

1. The challan does **not** print the pallets per workcell.
2. The split can be known when the pull lists are pasted **or** only at the truck, so it can be entered at either time.

## 8. What was built

| Part | Where |
|---|---|
| Rules (plan, report split) | `electron/ipc/workcellPallets.ts`; the same rules for the API in `packages/shared` |
| Table, save/load, ready/complete check, reports | `electron/ipc/database.ts` |
| "Pallets by workcell" box, read-only total | `src/components/new-dispatch/WorkcellPalletsCard.tsx`, `DispatchLogisticsPanel.tsx` |
| "By workcell" report and CSV | `src/components/reports/WorkcellReportTable.tsx`, `reportUtils.ts` |
| Dashboard card | `src/components/dashboard/WorkcellPalletsChart.tsx` |
| Central API | `apps/api/src/db/schema.ts`, `migrations/0001_workcell_pallets.sql`, `services/dispatches.ts`, `services/sync.ts` |
| Tests | `scripts/test-auth.cjs` §12, `apps/api/test/api.test.ts` "pallets per workcell" |
