import { stemText } from '@offmap/shared';

// Token search for lists already in memory (Discover pins, the route-planner
// autocomplete). Every query word must start some word of the haystack, in
// any order, so "Met Museum" finds "The Metropolitan Museum of Art". Both
// sides are normalized and stemmed by @offmap/shared's stemText first, so
// "libraries" finds "Library", "Café" finds "Cafe" and "pop-up" finds "Pop Up".
// For synonym-aware matching ("old clothes" → thrift shops) use
// matchesExpansion(…, expandQuery(term)) from @offmap/shared instead.
export function tokenize(term: string): string[] {
  return stemText(term).split(' ').filter(Boolean);
}

export function matchesTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const hay = ` ${stemText(haystack)} `;
  return tokens.every((tok) => hay.includes(` ${tok}`));
}
