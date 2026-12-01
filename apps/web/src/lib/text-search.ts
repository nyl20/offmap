// A plain `text.includes(wholePhrase)` search misses reasonable queries like
// "Met Museum" against "The Metropolitan Museum of Art" — every word is
// present, just not as one contiguous substring. Splitting into tokens and
// requiring each to appear somewhere in the combined searchable text (in any
// order) fixes that without needing a real full-text search index here.
export function tokenize(term: string): string[] {
  return term.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesTokens(haystack: string, tokens: string[]): boolean {
  if (tokens.length === 0) return true;
  const lower = haystack.toLowerCase();
  return tokens.every((tok) => lower.includes(tok));
}
