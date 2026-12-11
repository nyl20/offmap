'use client';

import {
  MusicNotesIcon,
  FacebookLogoIcon,
  GlobeIcon,
  InstagramLogoIcon,
  SoundcloudLogoIcon,
  SpotifyLogoIcon,
  TiktokLogoIcon,
  YoutubeLogoIcon,
} from '@phosphor-icons/react/ssr';
import type { OrganizerSocialLink, SocialPlatformId } from '@offmap/shared';

import { ExternalLink } from '@/components/ui/external-link';
import { track } from '@/lib/tracking';
import styles from './social-links.module.css';

const ICONS: Record<SocialPlatformId, React.ReactNode> = {
  instagram: <InstagramLogoIcon weight="regular" size={18} />,
  tiktok: <TiktokLogoIcon weight="regular" size={18} />,
  website: <GlobeIcon weight="regular" size={18} />,
  soundcloud: <SoundcloudLogoIcon weight="regular" size={18} />,
  spotify: <SpotifyLogoIcon weight="regular" size={18} />,
  youtube: <YoutubeLogoIcon weight="regular" size={18} />,
  bandcamp: <MusicNotesIcon weight="regular" size={18} />,
  facebook: <FacebookLogoIcon weight="regular" size={18} />,
};

type SocialLinksProps = {
  links: OrganizerSocialLink[];
  /** When set, each click is recorded as a 'social_click' on this event. */
  eventId?: number;
  /** 'chips' shows the handle next to the icon; 'icons' is icon-only. */
  variant?: 'chips' | 'icons';
};

export function SocialLinks({ links, eventId, variant = 'chips' }: SocialLinksProps) {
  if (links.length === 0) return null;
  return (
    <ul className={`${styles.list} ${variant === 'icons' ? styles.iconsOnly : ''}`}>
      {links.map((link) => (
        <li key={link.id}>
          <ExternalLink
            href={link.url}
            rel="noopener noreferrer"
            className={styles.link}
            aria-label={`${link.label}: ${link.display}`}
            title={link.display}
            onClick={eventId ? () => track(eventId, 'social_click') : undefined}
          >
            {ICONS[link.id]}
            {variant === 'chips' ? <span>{link.id === 'instagram' || link.id === 'tiktok' ? link.display : link.label}</span> : null}
          </ExternalLink>
        </li>
      ))}
    </ul>
  );
}
