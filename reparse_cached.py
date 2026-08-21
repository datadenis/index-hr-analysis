"""Re-parse already-cached HTML with the current scraper.py logic and update
the DB, without re-fetching HTML or comment counts (keeps existing values)."""
import sqlite3

import scraper

conn = sqlite3.connect(scraper.DB_PATH)
scraper.init_db(conn)
conn.row_factory = sqlite3.Row
existing = {
    r["url"]: (r["broj_komentara"], r["broj_komentara_s_odgovorima"])
    for r in conn.execute("SELECT url, broj_komentara, broj_komentara_s_odgovorima FROM articles")
}

updated, missing_cache = 0, 0
for i, (url, (komentara, komentara_odgovori)) in enumerate(existing.items(), 1):
    path = scraper.CACHE_DIR / f"{scraper.cache_key(url)}.html"
    if not path.exists():
        missing_cache += 1
        continue
    html = path.read_text(encoding="utf-8")
    art = scraper.parse_article_html(url, html)
    art.broj_komentara = komentara
    art.broj_komentara_s_odgovorima = komentara_odgovori
    scraper.upsert(conn, art)
    updated += 1
    if i % 50 == 0:
        print(f"{i}/{len(existing)}")

conn.close()
print(f"Re-parsed and updated {updated} rows from cache ({missing_cache} missing cache files).")
