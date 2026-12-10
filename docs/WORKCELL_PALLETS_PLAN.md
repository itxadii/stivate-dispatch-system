# Pallets per workcell: plan

**Goal:** know how many pallets went to each workcell, alongside the parts count you already record per pull list.

**Status:** plan, nothing built · **Date:** 2026-12-11 · **Related:** [area code and login](AREA_CODE_AND_LOGIN_PLAN.md), [central system plan](MULTI_WAREHOUSE_ONLINE_PLAN.md), [implementation log](IMPLEMENTATION_LOG.md)

---

## 1. What the app records today

| What | Where it comes from | Stored |
|---|---|---|
| Parts | The pasted email line (`<ID> <pull list> <kit type> <workcell> <parts>`), per pull list | `dispatch_items.parts` |
| Kit type, workcell | The same line, now checked against the lists in Settings | `dispatch_items.kit_type`, `.workcell` |
| Pallets | Typed once for the whole truck | `dispatches.total_pallets` |

Nothing connects a pallet to a workcell, so "pallets to B26-MELLANOX this month" can't be answered. Splitting the total by parts share would be wrong: a KanBan part and a BoxBuild part don't take the same space.

## 2. Options

| | How it works | Typing per truck | Accuracy | Verdict |
|---|---|---|---|---|
| **A. Pallets per workcell** | After the pull lists are pasted, the dispatch page lists each workcell on the truck with a pallet count box. The truck's total pallets is the sum. | One number per workcell (usually 1–3) | Exact | **Recommended** |
| B. Pallets per pull list | A pallets column on every pull list row. | One number per pull list (often 10–20) | Exact, but awkward when several pull lists share one pallet (that needs fractions) | Only if each pull list gets its own pallets |
| C. Estimate from parts | Split the typed total by each workcell's share of parts. | None | Wrong whenever part sizes differ | Only to fill in **old** dispatches, labelled "estimated" |

## 3. How many pallets do the units fill?

Parts counts alone can't tell you. 100 KanBan bins and 100 BoxBuild units take very different space. The system needs one of two things:

1. **The loader's count.** The pallets are physically on the truck, so counting them per workcell is exact and takes seconds. This is the source of truth.
2. **A pallet factor: how many units fit on one pallet, per kit type.** For example, KanBan 60, BoxBuild 8, SMT 40. With factors the system can work out pallets from units:

   `pallets for a workcell = round up( units of each kit type ÷ that kit type's factor, added together )`

   Example: B26-MELLANOX has KanBan 120 units (120 ÷ 60 = 2.0) and SMT 10 units (10 ÷ 40 = 0.25). That's 2.25, so **3 pallets**.

**Recommendation: use both.**
- The system **suggests** the pallet count from the factors, and the loader **confirms or corrects** it. The confirmed number is what gets saved.
- If the two differ by more than a set amount, the dispatch is flagged. That catches typing mistakes and over- or under-packed pallets.
- **Where the factors come from:** nobody needs to know them up front.
  - Trucks that carry a single workcell (or a single kit type) give clean samples: units ÷ pallets.
  - After 2–4 weeks of counts, the app proposes a factor per kit type (the median of those samples). An admin accepts or edits it in Settings next to the kit type list.
  - The B warehouse database you're sending can seed the first factors the same way, from its single-workcell trucks.
- If a kit type's size varies too much for one number, the factor can go down to kit type + workcell, or to the pull list master (units per pallet per pull list).

## 4. Recommended design (A, with C for history)

### On the dispatch page
- A **Pallets by workcell** box under the pull lists shows one row per workcell found in the pull lists, with its parts total and a pallet count field. The field is pre-filled with the suggestion from the factors (section 3) once they exist.
- The **total pallets** field becomes read-only and shows the sum, so the challan, vehicle utilization and fleet reports keep working unchanged.
- Pull lists without a workcell (manual description lines) go into an **Other** row.
- When a workcell's last pull list is removed, its row disappears.
- **Mark ready** and **Complete** stay blocked until every row has a count of 1 or more.
- Empty-pallet return trips keep the single total, as today.

### Data
- New table `dispatch_workcell_pallets (dispatch_id, workcell, pallets)`. It is saved in the same transaction as the dispatch and checked against the workcell list like the pull lists.
- Old dispatches: show an estimate (C), marked "estimated" in reports and never written back as if it were counted.

### Reports
- **Pallets and parts by workcell**, by day, week or month, with the destination filter.
- Parts per pallet by workcell and kit type, which shows packing density and feeds the factors.
- Suggested vs counted pallets, listing the dispatches flagged for a big difference.
- The Loading summary Excel gets one column per workcell.
- A dashboard card: pallets by workcell this week.

### Central system (when the desktop starts syncing)
- The same table in Neon.
- The dispatch create/update payload gains `workcellPallets: [{ workcell, pallets }]`.
- `kit_type` and `workcell` join the central lookup lists, so every area uses the same names.

## 5. Questions before building

1. **Mixed pallets:** can one pallet carry pull lists for two workcells? If yes, count it under the workcell with the most parts on it (simple), or add a "Mixed" row (more exact, but reports need a rule for it).
2. Should the challan print the per-workcell pallet split?
3. Is the loader at the truck the one who knows these counts at loading time, or does it come from somewhere else (WMS, a sheet)?
4. Do you already have standard packing numbers (units per pallet) for any kit type? If so, they become the first factors and the history only refines them.
5. Is "parts" in the pasted email line the physical quantity, or the number of part lines or kits? The factor only works on a count that scales with space.

## 6. Steps and effort

| Step | Effort |
|---|---|
| Table, migration, save/load, main-process checks, tests | 0.5 day |
| Dispatch page box, auto total, ready/complete rules | 1 day |
| Reports, Excel columns, dashboard card | 1 day |
| Estimates for old dispatches | 0.5 day |
| Pallet factors: Settings field, suggestion, difference flag, proposed factors from history | 1 day |
| Central schema + API field | 0.5–1 day |
| **Total** | **4.5–5 days** |
