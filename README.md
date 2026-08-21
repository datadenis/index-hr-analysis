# Index.hr Content & Engagement Analysis

An independent analysis of publishing patterns and reader engagement on [Index.hr](https://www.index.hr),
Croatia's largest news portal, built entirely on publicly available data.

**Live dashboard:** https://datadenis.github.io/index-hr-analysis/

## What this is

A stratified sample of 600 articles, scraped across four separate months, parsed for structured
metadata (section, author/byline type, publish/edit timestamps, comment counts, headline patterns,
tags), and explored through an interactive, dependency-free HTML/JS dashboard.

Headline findings:
- The News section carries 39% of articles but 74% of comments — engagement is far more concentrated
  than publishing volume.
- Articles signed by a named person get ~4× more comments than newsroom- or wire-signed pieces.
- Domestic political figures draw 5-10× more comments than international politics of similar frequency.
- Headline "tricks" (question marks, numbers, video) show essentially no correlation with engagement.

Full methodology, sampling strategy, and known limitations are documented in
[`FEASIBILITY_NOTES.md`](./FEASIBILITY_NOTES.md).

## How it's built

- `scraper.py` — discovers article URLs from Index.hr's sitemap, caches raw HTML, parses it (BeautifulSoup),
  fetches comment counts via Index.hr's public comments API, and stores everything in SQLite.
- `export_dashboard_data.py` — exports the SQLite data into `docs/data.js` for the dashboard.
- `reparse_cached.py` — re-parses already-cached HTML after a scraper.py logic change, without
  re-fetching anything.
- `docs/` — the dashboard itself: static HTML/CSS/JS, no build step, no external dependencies
  (hand-rolled SVG charts, no charting library). Served directly by GitHub Pages from this folder.

## Running it locally

```bash
python scraper.py pilot-multi --months 2026-07,2026-05,2026-02,2025-11 --n 600 --min-age-days 14
python export_dashboard_data.py
python -m http.server 8731 --directory docs
```

Then open `http://localhost:8731`.

## Data & limitations

Comment counts are the only public proxy for engagement available (no view counts, shares, or
time-on-page). The sitemap caps at 1,000 entries/month, so the sample spans several separate months
rather than one continuous window. See `FEASIBILITY_NOTES.md` for the full list of data-quality caveats
uncovered while building this (template inconsistencies, evergreen content masquerading as fresh,
organizational vs. personal bylines, etc.).
