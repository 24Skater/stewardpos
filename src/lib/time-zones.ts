/**
 * IANA zone names for a picker: what the runtime knows, plus `UTC` (engines leave it out of the list)
 * and any zone already chosen, so a saved value is always one of the options.
 */
type IntlWithValues = { supportedValuesOf: (key: 'timeZone') => string[] };

export function timeZoneOptions(...selected: (string | null | undefined)[]): string[] {
  let known: string[] = [];
  try {
    known = (Intl as unknown as IntlWithValues).supportedValuesOf('timeZone');
  } catch {
    known = [];
  }
  return [...new Set(['UTC', ...known, ...selected.filter((zone): zone is string => !!zone)])].sort();
}
