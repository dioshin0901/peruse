// Turns any DOI spelling into one canonical form so two DOIs can be compared with ===.
// `raw?: string | null` means the argument may be a string, null, or missing entirely.
export function normalizeDoi(raw?: string | null): string | undefined {
  if (!raw) return undefined; // nothing to clean, so return "no DOI"

  const cleaned = raw
    .trim() // remove spaces at both ends
    .toLowerCase() // DOIs are case-insensitive, so lowercase them all
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, '') // strip "https://doi.org/" (or dx.doi.org)
    .replace(/^doi:\s*/, ''); // strip a leading "doi:" label

  return cleaned || undefined; // an empty string becomes undefined
}
