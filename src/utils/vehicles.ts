/**
 * Vehicle numbers come only from the admin-managed list (Settings > Vehicle numbers).
 * The main process rejects a vehicle that isn't on it, so these helpers just keep the form honest.
 */
import { findInList } from './lists';

export const isListedVehicle = (list: string[] | undefined, vehicleNo: string | null | undefined) =>
  findInList(list, vehicleNo) !== null;

/** A default (e.g. Settings' default vehicle) only if it is still on the list. */
export const listedVehicleOrEmpty = (list: string[] | undefined, vehicleNo: string | null | undefined) =>
  isListedVehicle(list, vehicleNo) ? String(vehicleNo) : '';

/**
 * Options for the vehicle dropdown. An older dispatch may use a vehicle that was since removed
 * from the list; it stays selectable for that dispatch so the form shows what was saved.
 */
export const vehicleOptions = (list: string[] | undefined, current: string | null | undefined) => {
  const options = (list || []).filter((v) => v.trim()).map((v) => ({ value: v, label: v }));
  if (String(current || '').trim() && !isListedVehicle(list, current)) {
    options.unshift({ value: String(current), label: `${current} (not in list)` });
  }
  return options;
};
