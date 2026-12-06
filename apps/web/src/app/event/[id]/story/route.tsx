import { ImageResponse } from 'next/og';
import { formatEventDateTime, formatPrice, resolveDisplayImageUrl } from '@offmap/shared';

import { getEventForPromo, imageAsDataUrl } from '@/lib/event-for-promo';

// 1080×1920 Instagram/TikTok Story image for an event: flyer, title, when,
// where, who — plus where to find it. GET /event/{id}/story
export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id <= 0) return new Response('Not found', { status: 404 });
  const promo = await getEventForPromo(id);
  if (!promo) return new Response('Not found', { status: 404 });
  const { event, organizer } = promo;

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? '';
  const flyer = await imageAsDataUrl(resolveDisplayImageUrl(event, supabaseUrl) ?? resolveDisplayImageUrl(event.venues, supabaseUrl));
  const accent = organizer?.accent_color ?? '#a874d8';
  const when = formatEventDateTime(event.start_time, event.end_time, event.event_kind);
  const where = [event.venues?.name, event.venues?.neighborhood ?? event.venues?.city].filter(Boolean).join(' · ');
  const presenter = organizer?.display_name ?? event.organizer_name;
  const handle = organizer?.instagram_handle ? `@${organizer.instagram_handle}` : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          padding: '110px 80px 90px',
          background: `linear-gradient(160deg, ${accent} 0%, #25150a 55%, #140b05 100%)`,
          color: '#f4f6fc',
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', fontSize: 40, fontWeight: 800, letterSpacing: 4 }}>
          OFFMAP<span style={{ color: accent }}>.</span>
        </div>

        <div style={{ display: 'flex', flex: 1, alignItems: 'center', justifyContent: 'center', margin: '50px 0' }}>
          {flyer ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={flyer}
              alt=""
              style={{ maxWidth: 920, maxHeight: 900, borderRadius: 36, objectFit: 'contain', boxShadow: '0 30px 80px rgba(0,0,0,0.5)' }}
            />
          ) : (
            <div style={{ display: 'flex', width: 700, height: 700, borderRadius: 36, background: 'rgba(255,255,255,0.08)' }} />
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 22 }}>
          <div style={{ display: 'flex', fontSize: event.title.length > 40 ? 64 : 80, fontWeight: 800, lineHeight: 1.08 }}>{event.title}</div>
          <div style={{ display: 'flex', fontSize: 40, fontWeight: 600, color: '#f0d9ff' }}>{when}</div>
          {where ? <div style={{ display: 'flex', fontSize: 36, color: '#d9d2e8' }}>{where}</div> : null}
          <div style={{ display: 'flex', fontSize: 32, color: '#c9c2d8' }}>
            {formatPrice(event.price_text, event.is_free)}
            {presenter ? ` · presented by ${presenter}` : ''}
          </div>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginTop: 60,
            padding: '28px 36px',
            borderRadius: 999,
            background: 'rgba(255,255,255,0.12)',
            fontSize: 32,
            fontWeight: 700,
          }}
        >
          <span>Tickets & details: link in bio</span>
          {handle ? <span style={{ color: accent }}>{handle}</span> : <span>on OFFMAP</span>}
        </div>
      </div>
    ),
    {
      width: 1080,
      height: 1920,
      headers: { 'Cache-Control': 'public, max-age=300' },
    }
  );
}
