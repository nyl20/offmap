// Map Maker badge: earned by getting community submissions approved onto
// the map (community_submissions.status = 'promoted'). Shared by the
// profile badge and the approval celebration popup.

export type MapMakerTier = { at: number; name: string; blurb: string };

export const MAP_MAKER_TIERS: MapMakerTier[] = [
  { at: 1, name: 'Map Maker', blurb: 'Put your first spot on the map' },
  { at: 5, name: 'Trailblazer', blurb: 'Five spots on the map, all thanks to you' },
  { at: 15, name: 'Atlas Legend', blurb: 'Fifteen spots — you’re drawing the map now' },
];

export type MapMakerStatus = {
  count: number;
  tier: MapMakerTier | null;
  next: MapMakerTier | null;
  /** 0–1 progress toward the next tier, counted from zero ("1 of 5"). */
  progress: number;
};

export function mapMakerStatus(count: number): MapMakerStatus {
  let tier: MapMakerTier | null = null;
  for (const t of MAP_MAKER_TIERS) if (count >= t.at) tier = t;
  const next = MAP_MAKER_TIERS.find((t) => t.at > count) ?? null;
  const progress = next ? Math.min(1, count / next.at) : 1;
  return { count, tier, next, progress };
}
