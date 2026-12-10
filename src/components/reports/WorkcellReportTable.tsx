import React from 'react';
import type { WorkcellSummaryRow } from '../../types';
import { workcellRowLabel } from './reportUtils';

/** Pallets and units by workcell area. */
export const WorkcellReportTable: React.FC<{ reportData: WorkcellSummaryRow[] }> = ({ reportData }) => {
  const totals = reportData.reduce(
    (a, r) => ({ pallets: a.pallets + r.pallets, units: a.units + (r.kind === 'not_split' ? 0 : r.units) }),
    { pallets: 0, units: 0 },
  );
  const hasNotSplit = reportData.some((r) => r.kind === 'not_split');

  return (
    <>
      <table className="table">
        <thead>
          <tr>
            <th>Workcell</th>
            <th className="text-right w-28">Trucks</th>
            <th className="text-right w-28">Pull lists</th>
            <th className="text-right w-32">Units</th>
            <th className="text-right w-28">Pallets</th>
            <th className="text-right w-36">Units per pallet</th>
          </tr>
        </thead>
        <tbody>
          {reportData.map((r) => {
            const special = r.kind !== 'workcell';
            return (
              <tr key={`${r.kind}-${r.workcell}`} className={special ? 'bg-slate-50 text-slate-500' : ''}>
                <td className={`whitespace-nowrap ${special ? 'italic' : 'font-bold text-slate-800'}`}>{workcellRowLabel(r)}</td>
                <td className="text-right tabular-nums">{r.trucks}</td>
                <td className="text-right tabular-nums">{r.kind === 'empty_return' ? '–' : r.pull_lists}</td>
                <td className="text-right tabular-nums">{r.kind === 'empty_return' ? '–' : r.units}</td>
                <td className="text-right tabular-nums font-bold text-slate-900">{r.pallets}</td>
                <td className="text-right tabular-nums">{r.units_per_pallet ?? '–'}</td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-50">
            <td className="font-bold text-slate-900">Total</td>
            <td />
            <td />
            <td className="text-right tabular-nums font-bold text-slate-900">{totals.units}</td>
            <td className="text-right tabular-nums font-bold text-slate-900">{totals.pallets}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      {hasNotSplit && (
        <p className="px-5 py-3 text-xs text-slate-500 border-t border-slate-100">
          <strong>Not split</strong> rows are trucks that carried several workcells before pallets were counted per
          workcell. Their units and pull lists are counted under each workcell; only their pallets can't be split.
        </p>
      )}
    </>
  );
};
