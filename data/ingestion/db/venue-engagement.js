// What deleting a venue or event would take with it. Every table below
// references venues/events with ON DELETE CASCADE (or SET NULL, for the
// pins), so a delete silently removes users' saves, check-ins, reviews and
// photos, or unpins an event source / organizer home venue. Cleanup scripts
// call these first and leave anything with engagement for a person to
// decide on.

const CHUNK = 200;

const VENUE_REFS = [
  ['saved_venues',       'venue_id',      'saved'],
  ['been_venues',        'venue_id',      'been there'],
  ['reviews',            'venue_id',      'reviews'],
  ['venue_event_photos', 'venue_id',      'photos'],
  ['organizers',         'home_venue_id', 'organizer home venue'],
  ['event_sources',      'venue_id',      'pinned event source'],
];

const EVENT_REFS = [
  ['saved_events',       'event_id', 'saved'],
  ['been_events',        'event_id', 'been there'],
  ['event_going',        'event_id', 'going'],
  ['reviews',            'event_id', 'reviews'],
  ['venue_event_photos', 'event_id', 'photos'],
];

async function engagement(db, ids, refs) {
  const found = new Map(); // id -> ['saved', 'reviews', ...]
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    for (const [table, column, label] of refs) {
      const { data, error } = await db.from(table).select(column).in(column, chunk);
      if (error) throw new Error(`${table} lookup failed: ${error.message}`);
      for (const row of data) {
        const list = found.get(row[column]) ?? [];
        if (!list.includes(label)) list.push(label);
        found.set(row[column], list);
      }
    }
  }
  return found;
}

/** Map of venue id -> what references it, for the ids that have any. */
export const venueEngagement = (db, ids) => engagement(db, ids, VENUE_REFS);

/** Map of event id -> what references it, for the ids that have any. */
export const eventEngagement = (db, ids) => engagement(db, ids, EVENT_REFS);
