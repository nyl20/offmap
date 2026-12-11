'use client';

import { useEffect, type AnchorHTMLAttributes } from 'react';
import type { EventInteractionKind } from '@offmap/db';

import { LinkButton } from '@/components/ui/button';
import { ExternalLink } from '@/components/ui/external-link';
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
  const Anchor = props.target === '_blank' ? ExternalLink : 'a';
  return (
    <Anchor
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
