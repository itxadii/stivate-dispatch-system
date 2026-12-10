import React, { useEffect, useState } from 'react';
import { Layers } from 'lucide-react';
import { CardHeader } from '../ui';
import { databaseService } from '../../services/ipc';
import type { WorkcellSummaryRow } from '../../types';

const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Pallets sent to each workcell area over the last 7 days. */
export const WorkcellPalletsChart: React.FC = () => {
  const [rows, setRows] = useState<WorkcellSummaryRow[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    const end = new Date();
    const start = new Date(end);
    start.setDate(start.getDate() - 6);
    databaseService
      .getWorkcellPallets(ymd(start), ymd(end))
      .then((r) => { if (!cancelled) setRows(r); })
      .catch((e) => {
        console.error('Failed to load pallets by workcell:', e);
        if (!cancelled) setRows([]);
      });
    return () => { cancelled = true; };
  }, []);

  const workcells = (rows || []).filter((r) => r.kind === 'workcell').sort((a, b) => b.pallets - a.pallets);
  const notSplit = (rows || []).find((r) => r.kind === 'not_split');
  const returns = (rows || []).find((r) => r.kind === 'empty_return');
  const max = Math.max(1, ...workcells.map((r) => r.pallets));
  const total = workcells.reduce((a, r) => a + r.pallets, 0) + (notSplit?.pallets || 0);

  return (
    <div className="card">
      <CardHeader
        icon={Layers}
        title="Pallets by workcell"
        subtitle={rows ? `Last 7 days · ${total} ${total === 1 ? 'pallet' : 'pallets'} sent` : 'Last 7 days'}
      />
      <div className="card-body">
        {rows === null ? (
          <div className="h-24 grid place-items-center text-sm text-slate-500">Loading…</div>
        ) : workcells.length === 0 && !notSplit ? (
          <div className="h-24 grid place-items-center text-sm text-slate-500">No pallets sent in the last 7 days.</div>
        ) : (
          <div className="space-y-3.5">
            {workcells.map((r) => {
              const label = r.workcell || 'Other';
              const tip = `${label}: ${r.pallets} pallets, ${r.units} units` +
                (r.units_per_pallet !== null ? `, about ${r.units_per_pallet} units per pallet` : '') +
                ` (${r.trucks} ${r.trucks === 1 ? 'truck' : 'trucks'})`;
              return (
                <div key={label} title={tip} className="grid grid-cols-[minmax(0,11rem)_1fr_auto] items-center gap-4 text-sm">
                  <span className="font-bold text-slate-700 truncate">{label}</span>
                  <div className="h-2.5 rounded-r bg-slate-100">
                    <div className="h-full rounded-r bg-brand" style={{ width: `${(r.pallets / max) * 100}%` }} />
                  </div>
                  <span className="tabular-nums text-right whitespace-nowrap">
                    <span className="font-bold text-slate-900">{r.pallets}</span>
                    <span className="text-slate-500"> pallets</span>
                    {r.units_per_pallet !== null && (
                      <span className="text-2xs text-slate-400 font-bold ml-2">{r.units_per_pallet} units/pallet</span>
                    )}
                  </span>
                </div>
              );
            })}
            {(notSplit || returns) && (
              <p className="pt-2 border-t border-slate-100 text-xs text-slate-500">
                {notSplit && <>{notSplit.pallets} pallets on {notSplit.trucks} older {notSplit.trucks === 1 ? 'truck' : 'trucks'} were not split by workcell. </>}
                {returns && <>{returns.pallets} empty pallets returned.</>}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
