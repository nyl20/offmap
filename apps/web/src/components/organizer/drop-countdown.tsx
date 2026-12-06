'use client';

import { useEffect, useState } from 'react';

function parts(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { d: Math.floor(s / 86400), h: Math.floor((s % 86400) / 3600), m: Math.floor((s % 3600) / 60), s: s % 60 };
}

/** Live "drops in 2d 04h 13m 09s" countdown; reloads the page when it hits zero. */
export function DropCountdown({ publishAt }: { publishAt: string }) {
  const target = new Date(publishAt).getTime();
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setNow(Date.now());
    const t = window.setInterval(() => {
      const n = Date.now();
      setNow(n);
      // The release job runs every 5 min; give it a moment before refreshing.
      if (n >= target + 60_000) window.location.reload();
    }, 1000);
    return () => window.clearInterval(t);
  }, [target]);

  if (now == null) return <span suppressHydrationWarning>soon</span>;
  if (now >= target) return <span>any minute now</span>;
  const { d, h, m, s } = parts(target - now);
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    <span style={{ fontVariantNumeric: 'tabular-nums' }}>
      {d > 0 ? `${d}d ` : ''}
      {pad(h)}h {pad(m)}m {pad(s)}s
    </span>
  );
}
