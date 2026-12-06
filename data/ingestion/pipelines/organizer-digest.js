// Weekly organizer digest: last 7 days of views / link clicks / going /
// saves / new followers per approved organizer who left weekly_digest on,
// emailed to their (private) application contact address.
//
//   npm run organizer-digest                 # send (or preview if no RESEND_API_KEY)
//   npm run organizer-digest -- --dry-run    # print, send nothing
//   npm run organizer-digest -- --force      # ignore the 6-day resend guard
//   npm run organizer-digest -- --only=<slug>
//
// Email goes through Resend's HTTP API (no SDK). Needs in .env:
//   RESEND_API_KEY      — without it this always previews instead of sending
//   DIGEST_FROM_EMAIL   — e.g. "OFFMAP <hello@yourdomain.com>" (a Resend-verified domain)
//   OFFMAP_SITE_URL     — public site origin for links, e.g. https://offmap.app
//
// ON HOLD (2026-12-05): not scheduled anywhere, and the opt-out toggle is
// hidden from the organizer profile editor. To turn it on: set the env vars
// above, re-add the toggle (organizers.weekly_digest, default true), and run
// this weekly (e.g. Mondays from scripts/run-daily-scrape.sh). Safe to
// re-run: organizers.last_digest_sent_at stops a second send within 6 days.
import 'dotenv/config';

import { getDb } from '../db/supabase.js';

const args = process.argv.slice(2);
const DRY_RUN = args.includes('--dry-run') || !process.env.RESEND_API_KEY;
const FORCE = args.includes('--force');
const ONLY = args.find((a) => a.startsWith('--only='))?.split('=')[1];
const SITE = (process.env.OFFMAP_SITE_URL ?? 'https://offmap.app').replace(/\/$/, '');
const FROM = process.env.DIGEST_FROM_EMAIL;
const RESEND_GUARD_MS = 6 * 24 * 3600 * 1000;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const n = (v) => Number(v ?? 0).toLocaleString('en-US');

function compose(org, s) {
  const subject = `Your week on OFFMAP: ${n(s.views)} views, ${n(s.link_clicks)} link clicks`;
  const rows = [
    ['Views', s.views],
    ['Ticket / link clicks', s.link_clicks],
    ['New “going”', s.going],
    ['Saves', s.saves],
    ['New followers', s.new_followers],
  ];
  const top = s.top_event ? `Top event: ${s.top_event} (${n(s.top_event_views)} views)` : null;
  const nudge =
    s.upcoming > 0
      ? `You have ${n(s.upcoming)} upcoming event${s.upcoming === 1 ? '' : 's'} on the map.`
      : 'You have no upcoming events on the map — post your next one so your followers hear about it.';

  const text = [
    `Hi ${org.display_name},`,
    '',
    'Here’s how your events did on OFFMAP in the last 7 days:',
    ...rows.map(([k, v]) => `  ${k}: ${n(v)}`),
    top ? `\n${top}` : '',
    '',
    nudge,
    '',
    `Dashboard: ${SITE}/account`,
    `Post an event: ${SITE}/organizer/events/new`,
    '',
    `Turn these emails off: ${SITE}/organizer/profile`,
  ].join('\n');

  const html = `<!doctype html><html><body style="margin:0;background:#f5ecc2;font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#292f1c">
<div style="max-width:520px;margin:0 auto;padding:32px 20px">
  <p style="font-weight:800;letter-spacing:.1em;margin:0 0 20px">OFFMAP<span style="color:${esc(org.accent_color ?? '#a874d8')}">.</span></p>
  <h1 style="font-size:22px;margin:0 0 6px">Your week, ${esc(org.display_name)}</h1>
  <p style="margin:0 0 20px;color:#5d6350">The last 7 days on OFFMAP.</p>
  <table style="width:100%;border-collapse:collapse;background:#fffdf6;border-radius:12px">
    ${rows.map(([k, v]) => `<tr><td style="padding:12px 16px;border-bottom:1px solid #eee">${esc(k)}</td><td style="padding:12px 16px;border-bottom:1px solid #eee;text-align:right;font-weight:700">${n(v)}</td></tr>`).join('')}
  </table>
  ${top ? `<p style="margin:18px 0 0">${esc(top)}</p>` : ''}
  <p style="margin:12px 0 24px">${esc(nudge)}</p>
  <p><a href="${SITE}/account" style="display:inline-block;background:#437742;color:#fffdf6;padding:12px 20px;border-radius:999px;text-decoration:none;font-weight:700">Open your dashboard</a></p>
  <p style="font-size:12px;color:#8b9078;margin-top:28px">You get this because weekly summaries are on for ${esc(org.display_name)}. <a href="${SITE}/organizer/profile" style="color:#8b9078">Turn them off</a>.</p>
</div></body></html>`;

  return { subject, text, html };
}

async function send(to, mail) {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: FROM, to: [to], subject: mail.subject, html: mail.html, text: mail.text }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
}

async function main() {
  if (!DRY_RUN && !FROM) throw new Error('DIGEST_FROM_EMAIL is required to send');
  const db = getDb();
  let q = db
    .from('organizers')
    .select('id, slug, display_name, accent_color, last_digest_sent_at, organizer_applications (contact_email)')
    .eq('status', 'approved')
    .eq('weekly_digest', true);
  if (ONLY) q = q.eq('slug', ONLY);
  const { data: organizers, error } = await q;
  if (error) throw new Error(error.message);

  const to = new Date();
  const from = new Date(to.getTime() - 7 * 24 * 3600 * 1000);
  let sent = 0, skipped = 0, failed = 0;
  console.log(`[digest] ${organizers.length} organizer(s), ${DRY_RUN ? 'DRY RUN (no email sent)' : 'sending'}`);

  for (const org of organizers) {
    const email = org.organizer_applications?.contact_email;
    if (!email) { skipped++; continue; }
    if (!FORCE && org.last_digest_sent_at && to - new Date(org.last_digest_sent_at) < RESEND_GUARD_MS) { skipped++; continue; }

    const { data: stats, error: statsErr } = await db.rpc('organizer_digest_stats', {
      p_organizer_id: org.id, p_from: from.toISOString(), p_to: to.toISOString(),
    });
    if (statsErr) { console.error(`[digest] ${org.slug}: ${statsErr.message}`); failed++; continue; }
    // Nothing happened and nothing coming up: don't send an all-zeros email.
    if (!stats.views && !stats.new_followers && !stats.upcoming) { skipped++; continue; }

    const mail = compose(org, stats);
    if (DRY_RUN) {
      console.log(`\n--- to ${org.slug} <${email.replace(/(^.).*(@.*$)/, '$1…$2')}>\n${mail.subject}\n${mail.text}`);
      continue;
    }
    try {
      await send(email, mail);
      await db.from('organizers').update({ last_digest_sent_at: to.toISOString() }).eq('id', org.id);
      sent++;
    } catch (err) {
      console.error(`[digest] ${org.slug}: ${err.message}`);
      failed++;
    }
  }
  console.log(`[digest] sent ${sent}, skipped ${skipped}, failed ${failed}`);
}

main().catch((err) => {
  console.error('[digest] fatal:', err.message);
  process.exit(1);
});
