#!/bin/bash
# Invoked by the com.mapapp.scrape LaunchAgent. launchd runs jobs with a
# minimal environment (no shell profile, no inherited PATH), so PATH is set
# explicitly here for node/npm (Homebrew).
#
# Mirrors MapApp/scripts/run-daily-scrape.sh, repointed at the actively-
# maintained offmap/data/ingestion pipeline (the legacy MapApp/src pipeline
# this replaced lacked local-spots.js's venue-category fix, the service-trade
# purge tooling, and the address/website enrichment passes).
#
# The LaunchAgent still fires daily, but not every scraper runs daily — see
# the tier lists below. Overrides, for testing:
#   SCRAPE_TIERS="daily every3 weekly"   force a tier set instead of the date
#   DRY_RUN=1                            print what would run, run nothing
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

PROJECT_ROOT="/Users/enzalimyint/Projects/MapApp/Code/MapApp/offmap/data/ingestion"
cd "$PROJECT_ROOT"

# ── Tiers ────────────────────────────────────────────────────────────────
# Chosen 2026-12-02 from 30 days of scrape_runs + event lead times (how long
# after first being seen an event is over). Names are each module's
# `export const name`; pipelines/runner.js warns about any that don't match.
#
# daily  — short-notice events (NYC Open Data: 53% over within 48h of first
#          seen; RA 8%, Eventbrite 7%, Luma 6%), all free. genericurl
#          self-throttles its paid Apify renders to ~weekly via
#          event_sources.min_recheck_hours, so it's cheap to run daily.
#          reddit is skipped by runner.js until REDDIT_CLIENT_ID is set.
DAILY="reddit timeout untappedcities luma eventbrite residentadvisor genericurl"  # nycopendata paused 2026-12-15 (permit feed; see runner.js)
# every3 — listed well ahead (NYC Parks ~1-4% over within 72h; exhibitions
#          ~0%). nycparks alone takes ~4h; dia/umma are billed Apify renders.
EVERY3="nycparks galleriesnow dia umma icp bureau easternmarket"
# weekly — permanent venues, not events. local-spots has run up to 27h;
#          both hit Overpass 406/502 errors. Sundays.
WEEKLY="local-spots osm_museums"
# Not scheduled — inserted 0 events in every run of the last 30 days:
#   dice thrillist met brooklynmuseum (unimplemented stubs), donyc (markup
#   changed), moma (HTTP 403), bbg (0 found), theskint (0 new). Still
#   runnable by hand: `npm run scrape -- <name>`.

if [[ -n "${SCRAPE_TIERS:-}" ]]; then
  TIERS="$SCRAPE_TIERS"
else
  TIERS="daily"
  # Days since the Unix epoch (UTC), so every-3-days has no year-boundary gap.
  (( $(date -u +%s) / 86400 % 3 == 0 )) && TIERS="$TIERS every3"
  [[ "$(date +%u)" == 7 ]] && TIERS="$TIERS weekly"
fi

HEAVY=""
[[ " $TIERS " == *" every3 "* ]] && HEAVY="$HEAVY $EVERY3"
[[ " $TIERS " == *" weekly "* ]] && HEAVY="$HEAVY $WEEKLY"
HEAVY="${HEAVY# }"
RUN_DAILY=0
[[ " $TIERS " == *" daily "* ]] && RUN_DAILY=1

if [[ -n "${DRY_RUN:-}" ]]; then
  echo "tiers: $TIERS"
  (( RUN_DAILY )) && echo "pass 1: npm run scrape -- $DAILY"
  [[ -n "$HEAVY" ]] && echo "pass 2: npm run scrape -- $HEAVY"
  exit 0
fi

mkdir -p logs
echo "===== $(date -u +%Y-%m-%dT%H:%M:%SZ) starting daily scrape (tiers: $TIERS) =====" >> logs/scrape.log

# The LaunchAgent fires at 4pm local (moved from 4am on 2026-12-08): at 4am
# the MacBook sat lid-closed on battery, so the job ran only during macOS's
# few-second maintenance wakes and scrapers hit their 30-min fetch timeouts
# (Eventbrite NYC failed 5 of 5 days, Dec 3-7). If the Mac is asleep at
# 4pm, launchd runs the job on next wake — when the network may still be
# coming up. Wait up to 5 min for connectivity before starting…
SUPABASE_HOST=$(grep -E '^SUPABASE_URL=' .env | cut -d= -f2- | tr -d '"' | sed -E 's#^https?://##; s#/.*$##')
for _ in $(seq 1 30); do
  if curl -s -o /dev/null --max-time 5 "https://${SUPABASE_HOST}"; then break; fi
  echo "[daily] network not ready — waiting 10s" >> logs/scrape.log
  sleep 10
done

# …then keep the machine awake (-i: no idle sleep) for exactly as long as
# the scrape runs. Two separate passes, daily tier first: each pass runs the
# post-scrape maintenance (geocoding, can_display, dedup) itself, so the
# day's fresh events are geocoded and displayable even if a multi-hour
# heavy-tier crawl later stalls or dies. `|| …` keeps one failed pass from
# skipping the other under `set -e`.
# word-splitting of the tier lists into separate args is intentional
# shellcheck disable=SC2086
if (( RUN_DAILY )); then
  echo "----- pass 1 (daily): $DAILY -----" >> logs/scrape.log
  caffeinate -i npm run scrape -- $DAILY >> logs/scrape.log 2>&1 \
    || echo "[daily] pass 1 exited with status $?" >> logs/scrape.log
fi
# shellcheck disable=SC2086
if [[ -n "$HEAVY" ]]; then
  echo "----- pass 2 (heavy): $HEAVY -----" >> logs/scrape.log
  caffeinate -i npm run scrape -- $HEAVY >> logs/scrape.log 2>&1 \
    || echo "[daily] pass 2 exited with status $?" >> logs/scrape.log
fi
echo "===== $(date -u +%Y-%m-%dT%H:%M:%SZ) finished daily scrape =====" >> logs/scrape.log
