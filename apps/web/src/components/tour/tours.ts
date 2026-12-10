// Step definitions for the in-app guided tours. Targets are `data-tour`
// anchors placed on the real UI (CSS Module class names are hashed per
// build, so they can't be used as selectors). A step whose target is
// missing or hidden — e.g. the city picker below 640px — is skipped by the
// overlay, so per-layout variants don't need separate step lists.

export type TourId = 'welcome' | 'discover' | 'member' | 'organizer';

export type TourStep = {
  /** CSS selector for the element to spotlight. Omitted → a centered card. */
  target?: string;
  title: string;
  body: string;
  /** Replaces `body` on touch devices (no hover, no lasso drawing). */
  touchBody?: string;
};

export type TourDef = {
  id: TourId;
  /** Page the tour runs on; starting it from elsewhere navigates here first. */
  route: string;
  /** Name shown on the Settings "Replay" button. */
  label: string;
  /** Seen-state is per signed-in user (and the tour needs one), not per browser. */
  perUser: boolean;
  steps: TourStep[];
  /** First step's buttons read "Show me" / "Not now" instead of Next / Skip. */
  intro?: boolean;
  /** Last step's primary button navigates here instead of just closing. */
  finalCta?: { label: string; href: string };
};

export const tourTarget = (id: string) => `[data-tour="${id}"]`;

export const TOURS: Record<TourId, TourDef> = {
  welcome: {
    id: 'welcome',
    route: '/',
    label: 'Welcome tour',
    perUser: false,
    intro: true,
    finalCta: { label: 'Open the map', href: '/discover' },
    steps: [
      {
        title: 'Welcome to OFFMAP',
        body: 'Things to do around you: new art shows, museum exhibits, indie bookstores, artist debuts. Want a 30-second tour?',
      },
      {
        target: tourTarget('market-switcher'),
        title: 'Pick your city',
        body: 'We cover NYC and Metro Detroit. Switch anytime from here.',
      },
      {
        target: tourTarget('home-search'),
        title: 'Search like you talk',
        body: 'Try “old clothes” or “jazz”. We match what you mean, not just the exact words.',
      },
      {
        target: tourTarget('home-categories'),
        title: 'Browse by vibe',
        body: 'Pick a category to see everything in it. Sign in to rank them so your favorites come first.',
      },
      {
        target: `${tourTarget('home-rails')} ${tourTarget('card')}`,
        title: 'Keep track',
        body: 'Tap the heart to save something for later, or plant the flag on places you’ve been.',
      },
      {
        target: tourTarget('nav-discover'),
        title: 'See it on the map',
        body: 'Everything here, plotted around you. Filter by area, category or route.',
      },
    ],
  },
  discover: {
    id: 'discover',
    route: '/discover',
    label: 'Map tour',
    perUser: false,
    steps: [
      {
        target: tourTarget('map-filters'),
        title: 'Filter the map',
        body: 'Search a neighborhood or venue, or pick a category to narrow the pins.',
      },
      {
        target: tourTarget('map-tools'),
        title: 'Draw or plan a route',
        body: 'Lasso an area to filter it, or set a start and end to see what’s along the way.',
        touchBody: 'Set a start and end point to see what’s along the way.',
      },
      {
        target: tourTarget('map-nearby'),
        title: 'What’s nearby',
        body: 'This list follows the map. Hover a pin for a quick preview, or click to open it.',
        touchBody: 'This list follows the map. Tap a pin or a row to open it.',
      },
    ],
  },
  member: {
    id: 'member',
    route: '/account',
    label: 'Profile tour',
    perUser: true,
    steps: [
      {
        target: tourTarget('profile-stats'),
        title: 'Level up by exploring',
        body: 'Mark places as been to grow your explorer level and fill in your stats.',
      },
      {
        target: tourTarget('profile-map'),
        title: 'Your personal map',
        body: 'Everything you’ve saved, visited and photographed, in one place.',
      },
      {
        target: tourTarget('profile-settings'),
        title: 'Make it yours',
        body: 'Set your home city and rank categories so Home shows your favorites first.',
      },
      {
        target: tourTarget('nav-saved'),
        title: 'Your saved list',
        body: 'Everything you’ve hearted, one tap away.',
      },
    ],
  },
  organizer: {
    id: 'organizer',
    route: '/account',
    label: 'Organizer tour',
    perUser: true,
    steps: [
      {
        target: tourTarget('org-new-event'),
        title: 'Post your first event',
        body: 'Add one-off events or multi-day exhibitions. Each gets a printable QR poster.',
      },
      {
        target: tourTarget('org-events'),
        title: 'Manage and pin',
        body: 'Edit or duplicate events here, and pin your headliner to the top of your page.',
      },
      {
        target: tourTarget('org-stats'),
        title: 'See what’s working',
        body: 'Daily views, link clicks and saves, plus where your visitors come from.',
      },
      {
        target: tourTarget('org-edit-profile'),
        title: 'Polish your page',
        body: 'Set your page color and a custom map pin, an emoji or your logo, that shows on Discover.',
      },
      {
        target: tourTarget('org-followers'),
        title: 'Followers get notified',
        body: 'Followers hear about every new event, and upcoming drops count down on your page.',
      },
    ],
  },
};

export function isTourId(value: string | null): value is TourId {
  return value != null && Object.prototype.hasOwnProperty.call(TOURS, value);
}
