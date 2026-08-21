"""
Index.hr content-performance scraper (pilot).

Discovers article URLs via the site's monthly sitemap, caches raw HTML to
disk, parses a fixed set of fields, fetches the comment count via the
public comments API, and writes everything to a local SQLite database.

Usage:
    python scraper.py discover --year 2026 --month 7           # list URLs found in a monthly sitemap
    python scraper.py pilot --year 2026 --month 7 --n 80        # run the pilot: fetch+parse+store N articles
    python scraper.py report                                    # print field-completeness report from the DB
"""

from __future__ import annotations

import argparse
import html as html_module
import json
import random
import re
import sqlite3
import sys
import time
import unicodedata
from dataclasses import dataclass, field, asdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

import requests
from bs4 import BeautifulSoup

BASE = "https://www.index.hr"
ROOT = Path(__file__).resolve().parent
CACHE_DIR = ROOT / "cache" / "articles"
SITEMAP_CACHE_DIR = ROOT / "cache" / "sitemaps"
DB_PATH = ROOT / "data" / "index_hr.db"
LOG_PATH = ROOT / "logs" / "scrape_log.jsonl"

# Generic desktop-Chrome UA. Deliberately NOT identifying (no contact info,
# no "bot"/"research" wording) per instruction to keep the scraper anonymous.
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
)

MIN_DELAY = 3.0
MAX_DELAY = 6.0
MAX_RETRIES = 4
TIMEOUT = 15

CACHE_DIR.mkdir(parents=True, exist_ok=True)
SITEMAP_CACHE_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH.parent.mkdir(parents=True, exist_ok=True)
LOG_PATH.parent.mkdir(parents=True, exist_ok=True)


def log(event: dict) -> None:
    event = {"ts": datetime.now(timezone.utc).isoformat(), **event}
    with open(LOG_PATH, "a", encoding="utf-8") as f:
        f.write(json.dumps(event, ensure_ascii=False) + "\n")


def polite_sleep() -> None:
    time.sleep(random.uniform(MIN_DELAY, MAX_DELAY))


def fetch(session: requests.Session, url: str, params: dict | None = None) -> requests.Response | None:
    """GET with retry+backoff. Returns None (and logs) on permanent failure."""
    last_exc = None
    for attempt in range(1, MAX_RETRIES + 1):
        try:
            resp = session.get(url, params=params, timeout=TIMEOUT)
            if resp.status_code == 200:
                return resp
            if resp.status_code in (429, 500, 502, 503, 504):
                wait = (2 ** attempt) + random.uniform(0, 1)
                log({"level": "warn", "url": url, "status": resp.status_code,
                     "attempt": attempt, "action": f"backoff {wait:.1f}s"})
                time.sleep(wait)
                continue
            # Non-retryable status (404, 403, ...)
            log({"level": "error", "url": url, "status": resp.status_code, "action": "give_up"})
            return resp
        except requests.RequestException as exc:
            last_exc = exc
            wait = (2 ** attempt) + random.uniform(0, 1)
            log({"level": "warn", "url": url, "error": str(exc), "attempt": attempt,
                 "action": f"backoff {wait:.1f}s"})
            time.sleep(wait)
    log({"level": "error", "url": url, "error": str(last_exc), "action": "give_up_after_retries"})
    return None


def cache_key(url: str) -> str:
    parsed = urlparse(url)
    slug = parsed.path.strip("/").replace("/", "__")
    return slug or "index"


def get_article_html(session: requests.Session, url: str) -> str | None:
    """Cache-first HTML fetch: never re-download an article we already have on disk."""
    path = CACHE_DIR / f"{cache_key(url)}.html"
    if path.exists():
        return path.read_text(encoding="utf-8")
    resp = fetch(session, url)
    polite_sleep()
    if resp is None or resp.status_code != 200:
        return None
    path.write_text(resp.text, encoding="utf-8")
    return resp.text


def get_monthly_sitemap(session: requests.Session, year: int, month: int) -> str | None:
    path = SITEMAP_CACHE_DIR / f"{year}-{month:02d}.xml"
    if path.exists():
        return path.read_text(encoding="utf-8")
    resp = fetch(session, f"{BASE}/sitemap.xml", params={"month": month, "year": year})
    polite_sleep()
    if resp is None or resp.status_code != 200:
        return None
    path.write_text(resp.text, encoding="utf-8")
    return resp.text


def discover_urls(session: requests.Session, year: int, month: int) -> list[dict]:
    """Returns list of {url, lastmod} from one monthly sitemap.

    NOTE: the sitemap caps at 1000 <url> entries per month and does not
    accept a day parameter, so for months with >1000 published articles
    this only covers the first few days of that month (see feasibility
    report). It is a real, confirmed limitation, not a parsing bug.
    """
    xml = get_monthly_sitemap(session, year, month)
    if xml is None:
        return []
    soup = BeautifulSoup(xml, "xml")
    out = []
    for url_tag in soup.find_all("url"):
        loc = url_tag.find("loc")
        lastmod = url_tag.find("lastmod")
        if loc and "/clanak/" in loc.text:
            out.append({"url": loc.text.strip(), "lastmod": lastmod.text.strip() if lastmod else None})
    return out


def discover_urls_multi(session: requests.Session, year_months: list[tuple[int, int]]) -> list[dict]:
    """discover_urls across several (year, month) pairs, deduped by URL."""
    seen: dict[str, dict] = {}
    for year, month in year_months:
        for item in discover_urls(session, year, month):
            seen.setdefault(item["url"], item)
    return list(seen.values())


def filter_older_than(items: list[dict], min_age_days: int, today: datetime | None = None) -> list[dict]:
    """Keep only items whose sitemap lastmod is at least min_age_days before
    'today', so comment counts have had time to mature (see feasibility
    notes: comments are still accumulating on very fresh articles)."""
    today = today or datetime.now(timezone.utc)
    cutoff = today.date().toordinal() - min_age_days
    out = []
    for item in items:
        lastmod = item.get("lastmod")
        if not lastmod:
            continue
        try:
            d = datetime.fromisoformat(lastmod).date()
        except ValueError:
            continue
        if d.toordinal() <= cutoff:
            out.append(item)
    return out


def rubrika_of(url: str) -> str:
    parts = urlparse(url).path.strip("/").split("/")
    return parts[0] if parts else ""


def stratified_sample(
    items: list[dict], n_target: int, min_per_rubrika: int = 10, max_share: float = 0.4, seed: int = 42
) -> list[dict]:
    """Sample across rubrike so that no single rubrika can dominate the
    validation sample (max_share) while small rubrike still get a minimum
    presence (min_per_rubrika) if the pool has enough articles."""
    rng = random.Random(seed)
    by_rub: dict[str, list[dict]] = {}
    for item in items:
        by_rub.setdefault(rubrika_of(item["url"]), []).append(item)
    for v in by_rub.values():
        rng.shuffle(v)

    pool_sizes = {k: len(v) for k, v in by_rub.items()}
    total_pool = sum(pool_sizes.values())
    cap = max(1, round(n_target * max_share))

    # min_per_rubrika is a floor per rubrika, but must not by itself exceed
    # n_target once summed across all rubrike (bites when n_target is small
    # relative to the number of distinct rubrike in the pool).
    effective_min = min(min_per_rubrika, max(1, n_target // max(1, len(pool_sizes))))

    alloc = {}
    for k, size in pool_sizes.items():
        proportional = round(n_target * size / total_pool) if total_pool else 0
        alloc[k] = max(min(effective_min, size), min(proportional, cap, size))

    def total_alloc() -> int:
        return sum(alloc.values())

    guard = 0
    while total_alloc() < n_target and guard < 10_000:
        guard += 1
        candidates = [k for k in alloc if alloc[k] < min(cap, pool_sizes[k])]
        if not candidates:
            break
        k = rng.choice(candidates)
        alloc[k] += 1

    out = []
    for k, n in alloc.items():
        out.extend(by_rub[k][:n])
    rng.shuffle(out)
    return out


def extract_caps_lead(first_paragraph_text: str) -> str | None:
    """Index.hr convention: articles often open with one or more ALL-CAPS
    words before the sentence continues in normal case, e.g.
    'CHELSEA će i sezonu ... započeti bez ...' -> 'CHELSEA', or
    'FRANCUSKA reprezentacija uvjerljivo ...' -> 'FRANCUSKA'.
    Take the leading run of words that are fully uppercase."""
    if not first_paragraph_text:
        return None
    words = first_paragraph_text.strip().split()
    caps_words = []
    for w in words:
        core = w.strip(".,:;!?\"'()")
        if not core:
            break
        # require at least one letter, and every letter uppercase
        letters = [c for c in core if c.isalpha()]
        if letters and all(c.isupper() for c in letters):
            caps_words.append(w)
        else:
            break
    if not caps_words:
        return None
    candidate = " ".join(caps_words).strip(".,:;!?")
    return candidate or None


def unescape_script_type(tag_html: str) -> str:
    return html_module.unescape(tag_html)


# Known wire-service bylines seen on Index.hr (autor field == agency name
# rather than a desk or a person). Extend as new ones are observed.
WIRE_AGENCIES = {"hina", "anadolu", "reuters", "afp", "ap", "dpa", "efe"}


def classify_source(autor: str | None, je_li_promo: bool | None) -> str | None:
    """Turn the free-text 'autor' byline into a coarse category, since in
    practice it is almost always an organizational label rather than a
    person's name (see feasibility notes)."""
    if not autor:
        return None
    if je_li_promo:
        return "promo"
    a = autor.strip().lower()
    if a in WIRE_AGENCIES:
        return "agencija"
    if a.startswith("index "):
        return "desk"
    # hybrid bylines like "HINA/Index Sport" are still organizational, not a
    # personal name -- catch them before falling through to "osoba"
    if "index" in a or any(agency in a for agency in WIRE_AGENCIES):
        return "desk"
    return "osoba"


def minutes_between(earlier_iso: str | None, later_iso: str | None) -> int | None:
    if not earlier_iso or not later_iso:
        return None
    try:
        t0 = datetime.fromisoformat(earlier_iso)
        t1 = datetime.fromisoformat(later_iso)
    except ValueError:
        return None
    return round((t1 - t0).total_seconds() / 60)


@dataclass
class ParsedArticle:
    url: str
    article_id: int | None = None
    naslov: str | None = None
    uvodni_dio_velikim_slovima: str | None = None
    lead: str | None = None
    rubrika: str | None = None
    datum_vrijeme_objave: str | None = None
    vrijeme_zadnje_izmjene: str | None = None
    autor: str | None = None
    autor_id: str | None = None
    broj_komentara: int | None = None
    broj_komentara_s_odgovorima: int | None = None
    broj_rijeci_teksta: int | None = None
    ima_video: bool | None = None
    broj_slika: int | None = None
    tagovi: str | None = None
    je_li_promo: bool | None = None
    je_li_kalendar_retrospektiva: bool = False
    izvor_sadrzaja: str | None = None  # "desk" | "agencija" | "osoba" | "promo"
    vrijeme_do_izmjene: int | None = None  # minutes between publish and last edit
    comment_thread_id: int | None = None
    http_status_ok: bool = True
    vrijeme_skrejpanja: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    parse_errors: str = ""  # comma-separated list of fields that failed to parse


def parse_article_html(url: str, raw_html: str) -> ParsedArticle:
    errors: list[str] = []
    art = ParsedArticle(url=url)
    soup = BeautifulSoup(raw_html, "html.parser")

    # article id from the URL (.../<slug>/<id>.aspx)
    m = re.search(r"/(\d+)\.aspx", url)
    art.article_id = int(m.group(1)) if m else None
    if art.article_id is None:
        errors.append("article_id")

    # rubrika from URL path: /<rubrika>/clanak/...
    path_parts = urlparse(url).path.strip("/").split("/")
    art.rubrika = path_parts[0] if path_parts else None
    if not art.rubrika:
        errors.append("rubrika")

    # JSON-LD NewsArticle block. Script type is HTML-entity-encoded
    # (application/ld&#x2B;json) in Index.hr's markup, so a literal
    # 'application/ld+json' string search misses it -- unescape first.
    ld_article = None
    for script in soup.find_all("script"):
        type_attr = script.get("type") or ""
        if unescape_script_type(type_attr) == "application/ld+json":
            try:
                data = json.loads(script.string or "")
            except (json.JSONDecodeError, TypeError):
                continue
            if isinstance(data, dict) and data.get("@type") == "NewsArticle":
                ld_article = data
                break

    if ld_article:
        art.datum_vrijeme_objave = ld_article.get("datePublished")
        art.vrijeme_zadnje_izmjene = ld_article.get("dateModified")
        art.lead = ld_article.get("description")
        keywords = ld_article.get("keywords")
        if keywords and not art.tagovi:
            art.tagovi = keywords
    else:
        errors.append("ld_json_block")

    # title. Some templates (e.g. "Index kalendar" / na-danasnji-dan retrospectives)
    # render a decorative logo <h1> before the real title <h1>, so a naive
    # soup.find("h1") grabs the wrong one -- explicitly skip any h1 that looks
    # like the site logo.
    h1 = soup.select_one("h1.js-main-title")
    if h1 is None:
        for candidate in soup.find_all("h1"):
            classes = candidate.get("class") or []
            if "js-logo" in classes or "logo" in classes:
                continue
            h1 = candidate
            break
    art.naslov = h1.get_text(strip=True) if h1 else None
    if not art.naslov:
        errors.append("naslov")

    # author (display name is frequently a desk byline e.g. "Index Sport"
    # rather than a personal name -- see feasibility report)
    author_el = soup.select_one(".author-name")
    art.autor = author_el.get_text(strip=True).split("|")[0].strip() if author_el else None
    if not art.autor:
        errors.append("autor")
    article_tag = soup.find("article", attrs={"data-author": True})
    art.autor_id = article_tag.get("data-author") if article_tag else None
    if article_tag:
        classes = article_tag.get("class") or []
        art.je_li_kalendar_retrospektiva = "calendar-container" in classes

    # publish date fallback (JS var) if ld+json missing/incomplete
    if not art.datum_vrijeme_objave:
        m2 = re.search(r'publishDateZ\s*=\s*"([^"]+)"', raw_html)
        if m2:
            art.datum_vrijeme_objave = m2.group(1)
        else:
            errors.append("datum_vrijeme_objave")

    # body text
    body_section = soup.select_one('section[aria-label="Tekst članka"]')
    paragraphs = body_section.find_all("p", recursive=True) if body_section else []
    body_text = "\n".join(p.get_text(" ", strip=True) for p in paragraphs if p.get_text(strip=True))
    if body_text:
        art.broj_rijeci_teksta = len(body_text.split())
        art.uvodni_dio_velikim_slovima = extract_caps_lead(paragraphs[0].get_text(" ", strip=True))
        if not art.uvodni_dio_velikim_slovima:
            errors.append("uvodni_dio_velikim_slovima")
    else:
        errors.append("broj_rijeci_teksta")
        errors.append("uvodni_dio_velikim_slovima")

    # images: count within top figure + inline gallery + body paragraphs' inline figures
    imgs = set()
    top_fig = soup.select_one("figure.img-container img")
    if top_fig and top_fig.get("src"):
        imgs.add(top_fig["src"])
    for img in soup.select(".gallery-inline-slider img, section[aria-label='Tekst članka'] img"):
        if img.get("src"):
            imgs.add(img["src"])
    art.broj_slika = len(imgs)

    # video: youtube iframe / embed anywhere in the article area
    art.ima_video = bool(
        soup.select_one(
            "article iframe[src*='youtube'], article .js-embed-youtube, "
            "section[aria-label='Tekst članka'] iframe"
        )
    )

    # tags: prefer the visible tag nav (more complete than ld+json keywords in some cases)
    tag_links = soup.select("nav.tags-holder a")
    if tag_links:
        art.tagovi = ", ".join(a.get_text(strip=True) for a in tag_links)
    elif not art.tagovi:
        errors.append("tagovi")

    # sponsored/promo: Index.hr labels these by putting a fixed string in the
    # author slot instead of a byline/desk name. Only "Sponzorirani članak"
    # has been observed in the pilot sample -- other disclosure wordings
    # (e.g. "PR članak", "Promo") may exist and should be checked for on
    # the full run.
    PROMO_AUTHOR_MARKERS = {"sponzorirani članak"}
    art.je_li_promo = (art.autor or "").strip().lower() in PROMO_AUTHOR_MARKERS

    # comment thread id, needed for a follow-up API call
    m3 = re.search(r"commentThreadId=(\d+)", raw_html)
    art.comment_thread_id = int(m3.group(1)) if m3 else None
    if art.comment_thread_id is None:
        errors.append("comment_thread_id")

    art.izvor_sadrzaja = classify_source(art.autor, art.je_li_promo)
    art.vrijeme_do_izmjene = minutes_between(art.datum_vrijeme_objave, art.vrijeme_zadnje_izmjene)

    art.parse_errors = ",".join(errors)
    return art


def fetch_comment_count(session: requests.Session, comment_thread_id: int) -> tuple[int | None, int | None]:
    resp = fetch(
        session,
        f"{BASE}/api/comments/v2",
        params={"sortBy": 0, "commentThreadId": comment_thread_id, "skip": 0, "take": 1},
    )
    polite_sleep()
    if resp is None or resp.status_code != 200:
        return None, None
    try:
        data = resp.json()
    except json.JSONDecodeError:
        return None, None
    return data.get("totalCount"), data.get("totalCountWithReplies")


def init_db(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS articles (
            url TEXT PRIMARY KEY,
            article_id INTEGER,
            naslov TEXT,
            uvodni_dio_velikim_slovima TEXT,
            lead TEXT,
            rubrika TEXT,
            datum_vrijeme_objave TEXT,
            vrijeme_zadnje_izmjene TEXT,
            autor TEXT,
            autor_id TEXT,
            broj_komentara INTEGER,
            broj_komentara_s_odgovorima INTEGER,
            broj_rijeci_teksta INTEGER,
            ima_video INTEGER,
            broj_slika INTEGER,
            tagovi TEXT,
            je_li_promo INTEGER,
            je_li_kalendar_retrospektiva INTEGER,
            izvor_sadrzaja TEXT,
            vrijeme_do_izmjene INTEGER,
            comment_thread_id INTEGER,
            http_status_ok INTEGER,
            vrijeme_skrejpanja TEXT,
            parse_errors TEXT
        )
        """
    )
    conn.commit()


def upsert(conn: sqlite3.Connection, art: ParsedArticle) -> None:
    d = asdict(art)
    d["ima_video"] = int(d["ima_video"]) if d["ima_video"] is not None else None
    d["je_li_promo"] = int(d["je_li_promo"]) if d["je_li_promo"] is not None else None
    d["je_li_kalendar_retrospektiva"] = int(d["je_li_kalendar_retrospektiva"])
    d["http_status_ok"] = int(d["http_status_ok"])
    cols = list(d.keys())
    placeholders = ", ".join("?" for _ in cols)
    updates = ", ".join(f"{c}=excluded.{c}" for c in cols if c != "url")
    conn.execute(
        f"INSERT INTO articles ({', '.join(cols)}) VALUES ({placeholders}) "
        f"ON CONFLICT(url) DO UPDATE SET {updates}",
        [d[c] for c in cols],
    )
    conn.commit()


def scrape_and_store(session: requests.Session, conn: sqlite3.Connection, sample: list[dict]) -> tuple[int, int]:
    ok, failed = 0, 0
    for i, item in enumerate(sample, 1):
        url = item["url"]
        print(f"[{i}/{len(sample)}] {url}")
        raw_html = get_article_html(session, url)
        if raw_html is None:
            failed += 1
            log({"level": "error", "url": url, "action": "skip_no_html"})
            continue
        try:
            art = parse_article_html(url, raw_html)
        except Exception as exc:  # noqa: BLE001 -- pilot must never crash on one bad article
            failed += 1
            log({"level": "error", "url": url, "error": repr(exc), "action": "skip_parse_exception"})
            continue

        if art.comment_thread_id:
            total, total_with_replies = fetch_comment_count(session, art.comment_thread_id)
            art.broj_komentara = total
            art.broj_komentara_s_odgovorima = total_with_replies

        upsert(conn, art)
        ok += 1
    return ok, failed


def run_pilot(year: int, month: int, n: int) -> None:
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept-Language": "hr-HR,hr;q=0.9"})

    conn = sqlite3.connect(DB_PATH)
    init_db(conn)

    urls = discover_urls(session, year, month)
    print(f"Discovered {len(urls)} article URLs in sitemap for {year}-{month:02d}.")
    if not urls:
        print("No URLs found -- aborting.")
        return

    sample = urls[:n]
    ok, failed = scrape_and_store(session, conn, sample)

    conn.close()
    print(f"\nDone. Parsed+stored: {ok}. Skipped/failed: {failed}.")
    print(f"DB: {DB_PATH}")
    print(f"Log: {LOG_PATH}")


def run_pilot_multi(year_months: list[tuple[int, int]], n: int, min_age_days: int, seed: int) -> None:
    """Phase A validation sample: discover across several months, drop
    anything younger than min_age_days (so comment counts have matured),
    then take a stratified-by-rubrika sample of size n."""
    session = requests.Session()
    session.headers.update({"User-Agent": USER_AGENT, "Accept-Language": "hr-HR,hr;q=0.9"})

    conn = sqlite3.connect(DB_PATH)
    init_db(conn)

    pool = discover_urls_multi(session, year_months)
    months_str = ", ".join(f"{y}-{m:02d}" for y, m in year_months)
    print(f"Discovered {len(pool)} unique article URLs across months: {months_str}")

    aged = filter_older_than(pool, min_age_days)
    print(f"{len(aged)} remain after dropping anything newer than {min_age_days} days.")
    if not aged:
        print("No URLs left after age filter -- aborting.")
        return

    sample = stratified_sample(aged, n, seed=seed)
    by_rub: dict[str, int] = {}
    for item in sample:
        by_rub[rubrika_of(item["url"])] = by_rub.get(rubrika_of(item["url"]), 0) + 1
    print(f"Sampled {len(sample)} articles, stratified by rubrika:")
    for k, v in sorted(by_rub.items(), key=lambda kv: -kv[1]):
        print(f"  {k:12s} {v}")

    ok, failed = scrape_and_store(session, conn, sample)

    conn.close()
    print(f"\nDone. Parsed+stored: {ok}. Skipped/failed: {failed}.")
    print(f"DB: {DB_PATH}")
    print(f"Log: {LOG_PATH}")


def run_report() -> None:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    rows = conn.execute("SELECT * FROM articles").fetchall()
    conn.close()
    if not rows:
        print("No rows in DB yet -- run the pilot first.")
        return

    n = len(rows)
    fields = [k for k in rows[0].keys() if k not in ("url", "parse_errors", "vrijeme_skrejpanja")]
    print(f"Rows: {n}\n")
    print(f"{'field':32s} {'non-null':>10s} {'%':>7s}")
    for f_ in fields:
        non_null = sum(1 for r in rows if r[f_] not in (None, ""))
        pct = 100 * non_null / n
        print(f"{f_:32s} {non_null:>10d} {pct:>6.1f}%")

    error_counts: dict[str, int] = {}
    for r in rows:
        for e in (r["parse_errors"] or "").split(","):
            e = e.strip()
            if e:
                error_counts[e] = error_counts.get(e, 0) + 1
    if error_counts:
        print("\nParse-error frequency:")
        for k, v in sorted(error_counts.items(), key=lambda kv: -kv[1]):
            print(f"  {k:32s} {v}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    p_disc = sub.add_parser("discover", help="List article URLs found in one monthly sitemap")
    p_disc.add_argument("--year", type=int, required=True)
    p_disc.add_argument("--month", type=int, required=True)

    p_pilot = sub.add_parser("pilot", help="Fetch, parse and store a sample of articles from one month")
    p_pilot.add_argument("--year", type=int, required=True)
    p_pilot.add_argument("--month", type=int, required=True)
    p_pilot.add_argument("--n", type=int, default=80)

    p_multi = sub.add_parser(
        "pilot-multi",
        help="Phase A validation sample: multi-month discovery + age filter + stratified-by-rubrika sample",
    )
    p_multi.add_argument(
        "--months", required=True,
        help="Comma-separated YYYY-MM list, e.g. 2026-07,2026-04,2026-01,2025-10",
    )
    p_multi.add_argument("--n", type=int, default=600)
    p_multi.add_argument("--min-age-days", type=int, default=14)
    p_multi.add_argument("--seed", type=int, default=42)

    sub.add_parser("report", help="Print field-completeness report from the DB")

    args = parser.parse_args()

    if args.command == "discover":
        session = requests.Session()
        session.headers.update({"User-Agent": USER_AGENT})
        urls = discover_urls(session, args.year, args.month)
        print(f"{len(urls)} URLs")
        for item in urls[:20]:
            print(item["url"], item["lastmod"])
    elif args.command == "pilot":
        run_pilot(args.year, args.month, args.n)
    elif args.command == "pilot-multi":
        year_months = []
        for part in args.months.split(","):
            y, m = part.strip().split("-")
            year_months.append((int(y), int(m)))
        run_pilot_multi(year_months, args.n, args.min_age_days, args.seed)
    elif args.command == "report":
        run_report()


if __name__ == "__main__":
    sys.exit(main())
