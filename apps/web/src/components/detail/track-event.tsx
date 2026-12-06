'use client';

import { useEffect, type AnchorHTMLAttributes } from 'react';
import type { EventInteractionKind } from '@offmap/db';

import { LinkButton } from '@/components/ui/button';
import { track } from '@/lib/tracking';

/** Records one 'view' for this event when mounted (deduped per visitor per day server-side). */
export function TrackEventView({ eventId }: { eventId: number }) {
  useEffect(() => {
    track(eventId, 'view');
  }, [eventId]);
  return null;
}

type TrackedLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & {
  eventId: number;
  kind: EventInteractionKind;
};

/** A plain <a> that records a click of `kind` before the browser follows it. */
export function TrackedLink({ eventId, kind, onClick, ...props }: TrackedLinkProps) {
  return (
    <a
      {...props}
      onClick={(e) => {
        track(eventId, kind);
        onClick?.(e);
      }}
    />
  );
}

type TrackedLinkButtonProps = React.ComponentProps<typeof LinkButton> & {
  eventId: number;
  kind: EventInteractionKind;
};

/** LinkButton that records a click of `kind` (e.g. the ticket CTA). */
export function TrackedLinkButton({ eventId, kind, onClick, ...props }: TrackedLinkButtonProps) {
  return (
    <LinkButton
      {...props}
      onClick={(e) => {
        track(eventId, kind);
        onClick?.(e);
      }}
    />
  );
}
