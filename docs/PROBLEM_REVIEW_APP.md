# Problem review and team picks

A small standalone web app for reading problem statements, filtering them, and
saving each teammate's picks. It is separate from the judge platform: no tests,
solutions, submissions, scoreboard or raw archive files are exposed.

## Is an 11 GB Aiven database enough?

Yes — comfortably.

- The generated review catalog is about **5.3 MB** for **1,841 statements**
  across **209 collections** from all downloaded archives.
- Votes are tiny: one row per person per collection with a short list of slugs.
  Even 100 people choosing in 209 collections is only a few MB.
- The full mirrored archives are **19.66 GB**, so 11 GB would **not** hold them.
  That is why the catalog stores only extracted statement text and metadata —
  never PDFs, zips, test data, solutions or submissions.

## Collections

The catalog now includes all downloaded archives, grouped by contest year or
contest code:

| Source | Collections | Problems |
| --- | ---: | ---: |
| UKIEPC (normalized) | 6 | 75 |
| NCPC | 21 | 216 |
| GCPC | 15 | 180 |
| BAPC | 23 | 245 |
| Waterloo | 64 | 327 |
| ICPC archive (World Finals, CERC, NWERC, SWERC, etc.) | 80 | 798 |
| **Total** | **209** | **1,841** |

Most collections contain 9–13 problems; smaller or larger sets are kept as-is
rather than padded. Each person can choose up to **13** problems per collection
(or every problem in a smaller collection), including at most **2** bonus
problems where bonus problems exist. To change
those limits, edit the `buildCollections()` function in
`scripts/build-problem-review-catalog.mjs` and rebuild the catalog.

Additional filters:

- **Topic (estimated)** — keyword-derived from statement text. Labels end with
  `?` in the detail view to make clear they are estimates, not official tags.
- **Reading length** — `Short`, `Medium` or `Long`, based on statement size.
- **Difficulty** — shown only where the source provided it. Most newly
  extracted PDFs are `UNRATED`; UKIEPC is `MEDIUM`.

## Run it

From the repository root:

~~~powershell
node scripts/build-problem-review-catalog.mjs
node problem-review/server.mjs
~~~

Open `http://localhost:4173`. Teammates on the same network can open
`http://<this-computer-ip>:4173` if Windows Firewall allows that port. The
server binds to `0.0.0.0` by default.

Configuration (all optional):

| Variable | Default | Meaning |
| --- | --- | --- |
| `REVIEW_PORT` | `4173` | HTTP port |
| `REVIEW_HOST` | `0.0.0.0` | Bind address; use `127.0.0.1` for local only |
| `REVIEW_DATA_FILE` | `problem-review/data/votes.json` | Local vote file |
| `REVIEW_ADMIN_CODE` | unset | If set, “Everyone’s picks” needs this code |
| `DATABASE_URL` | unset | PostgreSQL/Aiven connection string; replaces the JSON file |

Useful commands:

~~~powershell
npm test --prefix problem-review
~~~

## Sharing with the team

1. Run the server on a machine everyone can reach, or on a small VPS.
2. Send them the URL.
3. Each person types their name once, filters/reads problems, ticks their
   picks, and presses **Save my picks**.
4. Open **Everyone’s picks** to see counts per problem and every teammate's
   choices.

Names are treated case-insensitively, so `Elham` and `elham` are the same
voter. Saving again updates that person's picks rather than adding duplicates.

If `REVIEW_ADMIN_CODE` is not set, everyone can open the results tab. If it is
set, only people with the code can see the full picks view. For an
internet-accessible deployment, put the app behind HTTPS and a reverse proxy;
the app intentionally has no account system.

## Aiven PostgreSQL

Create a PostgreSQL service in Aiven, copy its service URI, and install the
optional `pg` dependency once:

~~~powershell
npm install --prefix problem-review
~~~

Then run the server with the connection string in the environment (do not put
it in a file that gets committed):

~~~powershell
$env:DATABASE_URL = "postgres://user:password@host:port/db?sslmode=require"
node problem-review/server.mjs
~~~

The table `problem_review_votes` is created automatically on startup:

~~~sql
collection_id text not null,
voter_key text not null,
voter_name text not null,
picks jsonb not null,
updated_at text not null,
primary key (collection_id, voter_key)
~~~

Aiven's `sslmode=require` connection string works directly. Switching from the
JSON file to PostgreSQL does not migrate old votes; do the first vote round on
the storage backend you intend to keep.

## Rebuilding the catalog

~~~powershell
node scripts/build-problem-review-catalog.mjs
~~~

The generator reads:

- `examples/ukiepc/problems/*/problem.json` for the normalized UKIEPC set.
- Statement PDFs under `examples/contest-archives/`, using the dependency-free
  extractor in `problem-review/pdf-text.mjs`. Problems are split from
  `Problem A …` headers; scanned/image-only PDFs are skipped.
- Waterloo statement HTML pages under `examples/contest-archives/waterloo/`.

It deliberately excludes solution, editorial and slide PDFs, mirrored PDFs that
are already covered by a dedicated source (NCPC, GCPC, BAPC, UKIEPC), raw
`.in`/`.out` data, archives, and judge files. The catalog contains only review
fields: `slug`, `title`, `difficulty`, `tags`, estimated `topics`,
`readingLength`, `statement`, `inputFormat`, `outputFormat`, `source`,
`sourceUrl` and bonus flags. Tests, solutions, checker files and submission
data are never copied.

Temporary generator filters for debugging:

| Variable | Meaning |
| --- | --- |
| `REVIEW_MAX_PDFS` | Process only the first N statement PDFs |
| `REVIEW_PDF_FILTER` | Regular expression to select archive-relative PDF paths |

Leave both unset for a normal full rebuild.

## API

| Endpoint | Use |
| --- | --- |
| `GET /api/catalog` | Collections and review-safe problem statements |
| `GET /api/health` | Storage type and whether results need an admin code |
| `GET /api/my-votes?collectionId=&voter=` | Load one person's saved picks |
| `PUT /api/my-votes` | Save `{ collectionId, voter, picks }` |
| `GET /api/results?collectionId=` | All voters and totals; admin code header when enabled |
