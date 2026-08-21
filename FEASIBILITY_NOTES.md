# Faza 1 — nalaz izvedivosti (pilot: 80 članaka, srpanj 2026)

## 1. Struktura izvora

- **Sitemap**: `https://www.index.hr/sitemap.xml?month=M&year=Y`, dostupan od 2002. **Ograničen na točno 1000 `<url>` unosa po mjesecu i ignorira svaki dodatni parametar (npr. `day=`).** Za kolovoz 2026, 1000 unosa pokriva samo prva 4 dana mjeseca — nije potpun popis mjeseca za portal ovog volumena (~250-350 čl./dan).
- Stranica je **server-rendered** (klasični ASP.NET/Razor-ish HTML), nema `__NEXT_DATA__` ni JS okvir — `requests` + `BeautifulSoup` je dovoljno, headless browser nije potreban.
- **robots.txt** ne zabranjuje ništa.
- Postoji i `/rss` feed (zadnjih ~150 članaka, sve rubrike) — koristan za "najnovije", ne za povijest.

## 2. Ključna otkrića o strukturi članka

- **Naslov, lead, datumi, ključne riječi**: u `<script type="application/ld+json">` bloku (shema `NewsArticle`). **Pažnja**: Index HTML-entity-kodira atribut kao `application/ld&#x2B;json` — doslovna string-usporedba `"application/ld+json"` promašuje blok ako se prije toga ne dekodira HTML entitet (`html.unescape`). Ovo polje daje `datePublished` i `dateModified` u ISO 8601 s vremenskom zonom — čisto i pouzdano.
- **Broj komentara**: NIJE u HTML-u. Učitava se odvojenim JSON pozivom `GET /api/comments/v2?commentThreadId=<id>&skip=0&take=1`, koji vraća `totalCount` i `totalCountWithReplies`. `commentThreadId` (različit od `articleId`!) izvlači se iz JS varijable u HTML-u (`commentsUrl = '...commentThreadId=XXXX...'`). Endpoint radi bez autentikacije/cookieja.
- **Tijelo teksta**: `<section aria-label="Tekst članka">` sadrži `<p>` tagove (izmiješano s oglasnim `<div>` blokovima koje treba preskočiti).
- **Uvodni dio velikim slovima**: potvrđen obrazac — prva riječ/riječi prvog paragrafa pisane su verzalom prije nego rečenica nastavi malim slovima (npr. "CHELSEA će i sezonu..."). Izdvaja se jednostavnim word-splitom (uzimanje vodećeg niza riječi koje su `str.isupper()`), ne regexom nad cijelom rečenicom.
- **Autor**: HTML div `.author-name`. **Ovo polje je najčešće redakcijska oznaka, ne osoba** (`Index Vijesti`, `Index Sport`, `Hina`, `Anadolu`), imenovani novinari su rijetkost u uzorku (2/80 = 2.5%, oba u "vijesti"). Postoji i skriveni `data-author="[ID]"` na `<article>` tagu — numerička identifikacija autora/deska, korisna i kad je prikazano ime generičko.
- **Sponzorirano/promo**: **slučajno otkriven pouzdan signal** — kad je članak sponzoriran, polje autora doslovno sadrži `"Sponzorirani članak"` umjesto imena/deska. Potvrđeno na 1 primjeru u pilotu (zdravstvena poliklinika, s punim setom promo tagova poput `#popust 15 posto`). Druge moguće varijante ("PR članak", "Promo") nisu još potvrđene — treba provjeriti na većem uzorku.
- **Rubrika**: prvi segment path-a URL-a (`/sport/clanak/...` → `sport`). Pouzdano i jednostavno.
- **Tagovi**: `<nav class="tags-holder">` linkovi, dupliciraju se (ali čišće) u `keywords` polju JSON-LD-a.
- **Slike/video**: broj slika brojanjem `<img>` unutar glavne figure + galerije + teksta; video detekcija preko YouTube iframe/embed klasa unutar članka.
- **Poseban predložak "Index kalendar"** ("na današnji dan..."): retrospektivni evergreen sadržaj s drugačijom HTML strukturom (`article.calendar-container`, dupli `<h1>` — prvo logo pa naslov). Otkriven jer je lomio naivni `naslov` selektor; sad eksplicitno detektiran i označen poljem `je_li_kalendar_retrospektiva`. **Ovo je metodološki bitno**: takvi članci imaju datum objave star i po 15-19 godina (2007-2009), ali se pojavljuju u sitemapu s novim `lastmod` jer se redovito re-touch-aju/re-feature-aju. Za analizu "volumena objave po rubrici/danu" treba ih isključiti ili posebno tretirati — inače umjetno naduvaju broj "objava" u rubrici vijesti bez da su stvarni novi editorial rad.
- **"Uživo" (live-blog) članci**: nemaju `<p>` strukturu u tijelu teksta (žive vijesti idu kroz zaseban feed s `<time>` unosima) — `broj_rijeci_teksta` i `uvodni_dio_velikim_slovima` legitimno nedostaju za taj tip sadržaja, ne radi se o parser bugu. U pilotu je to bio 1/80 slučaj.

## 3. Pouzdanost polja (pilot, n=80, mješavina rubrika)

| Polje | Pokrivenost | Napomena |
|---|---|---|
| url, article_id | 100% | iz URL-a |
| naslov | 100% | nakon ispravka za kalendar-predložak |
| rubrika | 100% | iz URL-a |
| datum_vrijeme_objave | 100% | JSON-LD, ISO8601+tz |
| vrijeme_zadnje_izmjene | 100% | JSON-LD `dateModified` — jednako `datePublished` ako članak nije uređivan nakon objave |
| autor (naziv) | 100% | ali ~95% generički desk/agencija, ne osoba |
| autor_id | 100% | numerički, radi i kad je naziv generički |
| broj_komentara | 100% | zaseban API poziv, brz (take=1) |
| broj_rijeci_teksta | 98.8% | nedostaje samo za "uživo" predložak |
| uvodni_dio_velikim_slovima | 97.5% | nedostaje kad stvarno ne postoji (nije uvijek editorial konvencija) ili kod "uživo" predloška |
| tagovi | 100% | |
| ima_video, broj_slika | 100% | |
| je_li_promo | 100% (1 od 80 = True) | pouzdano za potvrđenu varijantu stringa; nepotvrđeno za ostale moguće varijante |
| je_li_kalendar_retrospektiva | 100% | 5/80 (6.25%) u pilotu |

**Zaključak**: sva tražena polja su realno dostupna i s visokom pouzdanošću (>97%), uz dva poznata, dokumentirana izuzetka (live-blog predložak, kalendar-retrospektiva) koja treba posebno tretirati, ne kao grešku parsera.

## 4. Realan doseg arhive

- Sitemap seže do 2002., ali je **efektivno korišten za otkrivanje URL-ova, ne za potpuni popis**: uz strop od 1000/mjesec i portal koji danas objavljuje ~250-350 čl./dan, mjesečni sitemap pokriva otprilike **prva 3-4 dana svakog mjeseca**, bez obzira koliko davno.
- Provjereno na kolovozu 2026: 1000 URL-ova = dani 1.-4. kolovoza.
- **Ovo je ozbiljno ograničenje** za "sustavan uzorak kroz duže razdoblje". Nije problem parsanja — problem je izvora podataka.
- **Preporučene opcije** (biraj jednu ili kombinaciju za veliki scrape):
  1. **Uzimati prva N dana svakog mjeseca kroz npr. 12-18 mjeseci** — daje pravu kronološku/rubričnu raznolikost, ali sustavno preferira početak mjeseca (bez poznatog razloga da to unosi pristranost prema danu-u-tjednu, jer 1. dan mjeseca rotira kroz sve dane u tjednu tijekom godine — ovo je zapravo **prihvatljivo rješenje** ako se uzme dovoljno mjeseci, jer se dan-u-tjednu efekt prosječi).
  2. Kombinirati sitemap (za povijest) + `/rss` (za tekuće, zadnjih ~150) + dnevne snapshotove kategorija (`/vijesti`, `/sport`, ...) tijekom perioda prikupljanja za gušće pokrivanje "svježih" dana.
  3. Manji fokus, veća dubina: umjesto "reprezentativan uzorak cijele godine", uzeti **jedan neprekinuti period od npr. 60-90 dana** (moguće samo unatrag do zadnjih ~2-3 mjeseca, gdje se poklapaju sitemap-dostupnost i dovoljno zrelo vrijeme za komentare) — statistički čišće za pitanja o satu/danu objave, iako kraći period.
  - **Moja preporuka**: opcija 3 za glavnu analizu (dan/sat objave, obrasci naslova) jer izbjegava sustavnu pristranost prema početku mjeseca; opcija 1 kao dodatak ako želiš prikazati sezonske/godišnje trendove u sažetku.

## 5. Metodološki problem: komentari rastu s vremenom

Potvrđeno u pilotu: raspon broj_komentara je 0-99 (medijan 5) na uzorku starom ~7 tjedana (objavljeno 1.7.2026., skrejpano 20.8.2026.) — dovoljno da su brojevi stabilizirani, ali to je slučajno jer je pilot uzet iz najstarijeg dijela dostupnog mjeseca.

**Preporuka**: **skrejpati samo članke starije od N dana** (predlažem N=14, moguće i 7 za brže vijesti vs. 30 za analize/magazin gdje engagement duže raste), ne re-skrejpati isti set kasnije. Razlozi:
- Re-skrejpanje istog seta nakon X tjedana zahtijeva dvostruko duže trajanje projekta i dvostruko HTTP opterećenje za marginalnu dobit — jer starost-do-stabilizacije variira po rubrici/temi (sport livea komentiraju odmah, dugoročne teme kasnije), pa "fiksni prozor" (npr. mjeri se točno 24h nakon objave) ipak ne rješava usporedivost bolje od praga "dovoljno star".
- Prag od 14 dana je dovoljan za >95% engagementa (news komentari tipično izumru unutar 48-72h, prema iskustvu s portalima), a istovremeno ne prisiljava na čekanje mjesecima.
- U izvještaju metodologije jasno navesti: "Broj komentara mjeren je najranije 14 dana nakon objave; ne mjeri se engagement u prvih 14 dana niti brzinu rasta."

## 6. Snapshotovi naslovnice — vrijedi li?

**Da, ali kao poseban, manji paralelni projekt, ne kao preduvjet za glavnu analizu.**
- Tehnički izvedivo: `https://www.index.hr/` je server-rendered, sadrži ~190 linkova na članke u DOM redoslijedu (= implicitna pozicija/rang). Nema potrebe za headless browserom.
- Trošak: 20-30 min interval kroz 2 tjedna = ~700-1000 dohvata jedne stranice od 350KB — trivijalno u odnosu na scraping članaka.
- **Vrijednost**: jak signal (koliko dugo članak ostaje na naslovnici i na kojoj poziciji) koji ni RTL-ov Tealium/Gemius setup obično ne daje direktno iz javnih podataka — bio bi diferencijator u projektu.
- **Preporuka**: pokreni ga **paralelno i odmah**, kao pozadinski proces koji radi sam za sebe (cron/scheduled task, 20-30 min), dok se glavni scraper članaka razvija — do trenutka kad budeš spreman za analizu imat ćeš 1-2 tjedna podataka gotove. Ne čekaj da prvo završi članak-scraping pa tek onda počneš ovo, jer je vremenski osjetljivo (ne može se retroaktivno nadoknaditi).

## 7. Alternativna/dodatna analiza vrijedna razmatranja

- **Autor/desk konzistentnost**: s obzirom da su autori uglavnom deskovi ("Index Vijesti", "Index Sport"...), analiza "konzistentnosti po autoru" prirodnije postaje **analiza konzistentnosti po (rubrika × desk)** nego po pojedincu — vrijedno navesti eksplicitno u metodologiji da se izbjegne dojam da se prati produktivnost/kvaliteta pojedinih novinara (osjetljivo pitanje za buduće kolege).
- **Naslovi kao pitanja / brojevi u naslovu**: lako izvediv dodatak nad postojećim podacima (regex nad `naslov`), nema dodatnih tehničkih prepreka.
- Predlažem dodati: **duljina uvodnog CAPS dijela** (broj riječi u verzalu) kao prediktor — imamo ga već izdvojenog, jeftino je testirati korelira li s brojem komentara.

## 8. Rupe u metodologiji koje treba pošteno navesti

1. **Broj komentara je nesavršen proxy za engagement** (već prepoznato) — ne mjeri čitanost, dijeljenja, vrijeme na stranici; sustavno favorizira kontroverzne/polarizirajuće teme nad "korisnim" sadržajem.
2. **Sitemap ne daje nasumičan/potpun uzorak** — strop od 1000/mjesec sustavno uzima prve dane u mjesecu. Svaka analiza "po danu u mjesecu" ili "trend kroz mjesec" bit će nepouzdana ako se ne prijeđe na drugačiji izvor URL-ova (arhiva po rubrici, RSS akumulacija).
3. **"Index kalendar" evergreen sadržaj** može zagaditi brojanje "objava po danu/rubrici" ako se ne filtrira eksplicitno (sad imamo polje za to).
4. **"Uživo" članci** iskrivljuju broj_rijeci_teksta i comment-per-article usporedbu (jedan "uživo" članak može akumulirati stotine komentara i biti otvoren satima/danima — nije usporediv s običnim news člankom objavljenim jednom).
5. **Autor kao desk, ne osoba** — ograničava dubinu "autor konzistentnost" pitanja iz prijave (vidi točku 7).
6. **Nedostaje ground truth za "sponzorirano"** — potvrđena samo jedna varijanta oznake; moguće da postoje sponzorirani članci koji taj marker ne koriste (npr. barter/native content bez formalne oznake), pa je `je_li_promo` donja granica, ne potpun popis.
7. **Vremenska zona i "trenutak mjerenja" broja komentara nije fiksiran** po članku (mjeri se u trenutku scrapea, ne u fiksnom broju sati/dana nakon objave) — ublaženo pragom "stariji od N dana" (točka 5), ali ne eliminirano.
8. **Nema pristupa impression/view podacima** (Gemius/Dotmetrics razina) — sve zaključke o "podcijenjenim terminima objave" treba formulirati kao "podcijenjeno u odnosu na komentare", ne "podcijenjeno u posjetama", i to eksplicitno reći.

## 9. Kod

`scraper.py` (CLI: `discover`, `pilot`, `report`) — cachira sirovi HTML u `cache/articles/`, sitemape u `cache/sitemaps/`, sprema u `data/index_hr.db` (SQLite), loguje greške u `logs/scrape_log.jsonl`, ne pada na pojedinačnom neuspjelom članku. User-Agent je generički (Chrome desktop string, bez kontakt podataka) po zahtjevu za anonimnost; pauza 1-2s nasumično između svakog HTTP zahtjeva, retry s exponential backoffom (do 4 pokušaja) na 429/5xx/timeout.
