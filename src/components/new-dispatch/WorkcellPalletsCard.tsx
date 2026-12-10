import React from 'react';
import { Layers } from 'lucide-react';
import { CardHeader } from '../ui';
import type { Dispatch, DispatchItem } from '../../types';
import { isCountComplete, missingWorkcells, unitsFor, workcellLabel } from '../../utils/workcellPallets';

interface WorkcellPalletsCardProps {
  dispatch: Partial<Dispatch>;
  items: DispatchItem[];
  onChange: (workcell: string, value: string) => void;
}

/**
 * How many pallets go to each workcell area on this truck. Filled in when the split is known,
 * either when the pull lists are pasted or at the truck. Total pallets is the sum.
 */
export const WorkcellPalletsCard: React.FC<WorkcellPalletsCardProps> = ({ dispatch, items, onChange }) => {
  const rows = dispatch.workcell_pallets || [];
  if (dispatch.is_empty_pallets || rows.length === 0) return null;

  const complete = isCountComplete(rows);
  const missing = missingWorkcells(rows);
  const totalUnits = rows.reduce((a, r) => a + unitsFor(items, r.workcell), 0);

  return (
    <section className="card overflow-hidden" aria-labelledby="workcell-pallets-title">
      <CardHeader
        icon={Layers}
        title={<span id="workcell-pallets-title">Pallets by workcell</span>}
        subtitle="How many pallets go to each workcell area on this truck. Total pallets is the sum."
      />
      <table className="table">
        <thead>
          <tr>
            <th>Workcell</th>
            <th className="text-right w-32">Units</th>
            <th className="text-right w-36">Pallets</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const label = workcellLabel(r.workcell);
            const empty = r.pallets === null || r.pallets < 1;
            return (
              <tr key={r.workcell || '(other)'}>
                <td className="font-bold text-slate-800">
                  {label}
                  {!r.workcell && <span className="field-hint block">Pull lists without a workcell</span>}
                </td>
                <td className="text-right font-mono tabular-nums text-slate-600">{unitsFor(items, r.workcell)}</td>
                <td className="text-right">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    max={999}
                    value={r.pallets ?? ''}
                    onChange={(e) => onChange(r.workcell, e.target.value)}
                    placeholder="–"
                    aria-label={`Pallets for ${label}`}
                    aria-invalid={empty}
                    className={`input h-9 w-24 ml-auto text-right font-mono font-bold ${empty ? 'border-amber-300 bg-amber-50' : ''}`}
                  />
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr className="bg-slate-50">
            <td className="font-bold text-slate-900">Total</td>
            <td className="text-right font-mono tabular-nums font-bold text-slate-900">{totalUnits}</td>
            <td className="text-right font-mono tabular-nums font-bold text-slate-900 pr-6">
              {complete ? dispatch.total_pallets : '–'}
            </td>
          </tr>
        </tfoot>
      </table>
      {!complete && (
        <p className="px-5 py-3 text-xs font-bold text-amber-700 bg-amber-50 border-t border-amber-100" role="status">
          Enter pallets for {missing.join(', ')}. Mark ready and Complete need a count for every workcell.
        </p>
      )}
    </section>
  );
};
