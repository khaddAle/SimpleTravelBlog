# Architecture

Skeleton created in Phase 0; data model and sequence diagrams are filled in as
the corresponding phases land.

## Runtime topology

The application is a stateless HTTP service (port `4000`) that serves both the API
and the built SPA. It depends on three external services and writes structured
JSON logs to stdout. How those are provisioned and exposed is deployment-specific
and out of scope for this repo.

```mermaid
flowchart LR
  R[Reader Browser] -->|HTTPS| RP[Reverse proxy / ingress]
  E[Editor Browser] -->|HTTPS| RP
  RP -->|HTTP :4000| SVC[travel-blog Service]
  SVC --> P1[App replica 1]
  SVC --> P2[App replica 2]
  P1 & P2 --> MGO[(MongoDB)]
  P1 & P2 --> RDS[(Redis)]
  P1 & P2 --> S3[(S3-compatible object storage)]
  P1 & P2 -->|stdout JSON logs| LOG[Log collector]
```

## Delivery

This repo produces a single artifact: a multi-stage `linux/arm64` container image.
On a tagged release, CI builds that image and pushes it to a container registry
(GHCR). That image is the only output this repo is responsible for.

Deployment — orchestration manifests, ingress, TLS/exposure, secrets, backups, and
environment wiring — is environment-specific and lives outside this repo. To run
the app yourself you only need the image, a MongoDB, a Redis, an S3-compatible
bucket, and the environment variables it validates at boot (`src/config.ts`).

## Request flow

### Auth (login → CSRF-protected mutation → logout)

Sessions live in Redis (`sess:<sid>` → `{userId, csrfSecret, sessionVersion}`) and
end a fixed 14 days after login; use does not extend them. The session id is
delivered as a signed, HttpOnly, SameSite=Lax cookie. CSRF uses a double-submit
token: the per-session `csrfSecret` is mirrored into a readable `csrf` cookie and
must be echoed in `X-CSRF-Token` on mutations (verified constant-time against the
session). Login is rate-limited per `<username>:<ip>` (6 failures / 15 min → 429);
an attempt is counted before the password check, so parallel logins count too.

A session is valid only while its `sessionVersion` equals the user's (absent = 0).
A password change, an admin reset and a deactivation raise the user's number,
which ends every session of that user. The browser that changes its own password
gets a new session in the same response.

`<ip>` is the last public address in `X-Forwarded-For`: the app trusts the header
only from proxies with a private or loopback address (`trustProxy` in `app.ts`),
so values sent by the client are ignored. IPv6 clients are counted by their /64
network, because one customer can use every address in it.

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as Fastify
  participant M as Mongo
  participant R as Redis
  B->>F: POST /api/auth/login { username, password }
  F->>R: INCR loginfails:<user>:<ip> (EX 900 on first)
  Note over F: 7th attempt or later: 429, no password check
  F->>M: User.findOne({ username })
  F->>F: argon2.verify(hash, password)
  alt success
    F->>R: DEL loginfails:<user>:<ip> · SET sess:<sid> {userId, csrfSecret, sessionVersion} EX ttl
    F-->>B: 200 + Set-Cookie sid (HttpOnly) + csrf (readable)
  else fail
    F-->>B: 401 (429 on the 6th)
  end
  Note over B,F: later mutation
  B->>F: POST /api/... (sid cookie + X-CSRF-Token header)
  F->>R: GET sess:<sid>
  F->>M: User.findById (reject if missing, deactivated or other sessionVersion)
  F->>F: timingSafeEqual(session.csrfSecret, header)
  F-->>B: 200 / 401 (no session) / 403 (bad CSRF)
```

### App shell headers

`index.html` is sent with a `Content-Security-Policy` (`spa.ts`): only the app's
own files run as script, and no site may frame the app. Styles, images and
requests are not limited, because the app uses inline styles, external map tiles
and the place search. An inline script or a script from another host will not run.

### Image upload pipeline (multipart → 202 → SSE → WebP variants)

Upload is asynchronous. The route reads the multipart file, validates its mime
type, reserves an image shortId, registers an upload channel, and returns `202`
immediately with `{ uploadId, imageId }`. Transcoding then runs in the
background: a single sharp re-encode strips all metadata (so EXIF/GPS never
reach storage), producing a display variant (≤1600px) and a thumbnail (≤400px),
both WebP. Inputs over 110 megapixels are rejected. Up to
`IMAGE_PIPELINE_CONCURRENCY` images are processed at once, but one over 25
megapixels is processed alone, because decoding it can need up to about 1 GB. Before stripping, the EXIF capture date (`DateTimeOriginal`) is read
from the input and persisted as `Image.takenAt` — the *only* metadata retained,
and only in the database; GPS and everything else still never reach the stored
objects. `takenAt` drives the picker/library "Aufnahmedatum" sort; images
uploaded before this (and inputs with no EXIF) have no `takenAt` and sort behind.
Both objects are written to MinIO, the `Image` document is persisted,
and a `done` event carrying the image DTO is published. The browser tracks
progress over a Server-Sent-Events channel; because every channel buffers its
events, a client that connects after the pipeline finished still replays the
terminal `done`/`error`.

```mermaid
sequenceDiagram
  participant B as Browser
  participant F as Fastify
  participant H as ProgressHub
  participant S as sharp
  participant M as MinIO
  participant DB as Mongo
  B->>F: POST /api/images/upload (multipart, X-CSRF-Token)
  F->>F: validate mime · reserve imageId · uploadId
  F->>H: create(uploadId)
  F-->>B: 202 { uploadId, imageId }
  Note over F,H: background pipeline (not awaited)
  F->>H: publish progress 10
  F->>S: re-encode (strip EXIF) → display 1600 + thumb 400 (webp q80)
  F->>H: publish progress 60
  F->>M: PutObject posts/<imageId>-display.webp
  F->>M: PutObject posts/<imageId>-thumb.webp
  F->>H: publish progress 90
  F->>DB: Image.create({ shortId, keys, width, height, … })
  F->>H: publish done { image }
  B->>F: GET /api/images/upload/<uploadId>/progress (SSE)
  F->>H: subscribe (replays buffered events)
  H-->>B: data: progress … / done { image }
  Note over B,F: on error the pipeline publishes { type: error }
```

### Delete-if-referenced guard

Trips, images and GPS tracks cannot be deleted while content points at them.
`DELETE /api/trips/:id` checks for posts with that `tripId`; `DELETE
/api/images/:id` scans post blocks (image + gallery references); `DELETE
/api/tracks/:id` checks the posts' tracks and their draft snapshots. If any
referrer exists the route responds `409` with the list of referencing posts
(`{ id, title }`) instead of deleting — the editor's "where used" view
(`GET /api/images/:id/usage`) surfaces the same data. Unreferenced tracks are
removed together with unused images by the library's bulk "unused" delete.

## Data model

Mongoose models (`packages/backend/src/db/models/`). Posts carry an ordered
`Block[]` (the discriminated union from `@stb/shared`, validated on save) and a
denormalized German-language `searchText` rebuilt from title/subtitle/placeName +
block text on every save (german `$text` index).

A published post may also carry an optional, **typed** `draft` subdocument: a
snapshot of the editable fields written by the editor's autosave so an
in-progress edit never reaches readers (only the editor mapper `toEditorPostDto`
adds `draft`; public routes cannot). Its mere presence is the authoritative `hasPendingDraft` flag exposed
on the post DTO and summary. "Veröffentlichen" promotes the draft to the
top-level fields and clears it; "Änderungen verwerfen" drops it. Draft writes
save with `timestamps: false`, so `updatedAt` (which readers/sitemap rely on)
only moves when live content actually changes.

```mermaid
erDiagram
  USER ||--o{ POST  : authors
  USER ||--o{ IMAGE : uploads
  TRIP ||--o{ POST  : groups
  POST }o--o{ IMAGE : references
  POST }o--o{ TRACK : "tracks (0-2)"

  USER {
    string username "unique, lowercased"
    string passwordHash "argon2id"
    enum   role "admin | editor"
    date   deactivatedAt "nullable"
    number sessionVersion "optional, raised to end all sessions"
  }
  POST {
    string shortId "unique 6-char"
    string title
    string subtitle "optional"
    mixed  blocks "Block[] (shared union)"
    date   postDate
    string country "ISO alpha-2"
    string placeName
    number lat
    number lng
    objectId tripId "optional, indexed"
    enum   status "draft | published"
    objectId authorId
    date   publishedAt "set on first publish"
    string searchText "denormalized, german text index"
    object draft "optional autosave snapshot; readers never see it"
    array  tracks "0-2 { trackId, label, prefix? }"
    number utcOffsetMinutes "optional, photos' time zone"
  }
  TRACK {
    string shortId "unique"
    string originalFilename
    string name "from GPX"
    object stats "distance, ascent, descent, movingMs, start, end, ele range"
    array  moving "[start, end] intervals"
    array  points "thinned [lat, lon, ele, s, m] rows"
    string gpxKey "raw GPX in storage"
  }
  TRIP {
    string shortId "unique"
    string name "unique"
  }
  IMAGE {
    string shortId "unique"
    string originalFilename
    string mime
    string displayKey "webp <=1600px"
    string thumbKey "webp <=400px"
    number width
    number height
    objectId uploaderId
  }
  SETTINGS {
    string _id "singleton 'site'"
    string siteTitle
    string accentColor "#rrggbb"
    string logoKey "optional"
  }
```

Indexes: `User.username` unique · `Post.shortId` unique, `postDate -1`,
`country`, `tripId`, `searchText` text (german) · `Trip.shortId`+`name` unique ·
`Image.shortId` unique, `takenAt` · `Track.shortId` unique.

`autoIndex` is off in production. Instead `bootstrap/ensureIndexes.ts` creates
missing indexes at every start and logs one line per collection
(`Indexes of users: 1 before, 2 after, 0 failed`). An index that cannot be built,
for example because of duplicates, is logged and does not stop the app.

### GPS tracks

The pure track logic lives in `packages/shared/src/track/` so upload and reader
use the same code: `build` (distance, ±20 m height smoothing, ascent/descent,
moving time and intervals), `simplify` (time-synchronized thinning, 2 m / 1 m
tolerance), `interpolate` (position at a time, time at a distance), `photos`
(assign by filename prefix, place by capture time) and `timezone` (offset
suggestion). On upload the backend (`src/tracks/`) parses the GPX with cheerio
in XML mode, computes the stats on the **full** track and stores only the
thinned rows; the raw GPX goes to storage so tracks can be reprocessed.
Photo placement (`src/tracks/placement.ts`) runs at read time from the images'
`takenAt` + filename and the post's UTC offset, so the public route only sends
the result.

### Infrastructure adapters
- **Redis** (`src/redis/`): Sentinel-aware client factory; session store
  (`sess:<sid>` → `{userId, csrfSecret, sessionVersion}`, fixed TTL) and login rate limiter
  (`loginfails:<user>:<ip>`, windowed counter).
- **Object storage** (`src/storage/s3.ts`): MinIO/S3 wrapper (put/get/delete),
  client injectable for tests.
- **Config** (`src/config.ts`): zod env schema, fail-fast at boot.

## Frontend (Svelte 5 SPA)

`packages/frontend` is a Svelte 5 (runes) single-page app, hash-routed with
`svelte-spa-router`. It talks only to the backend HTTP API; all state lives
server-side.

```mermaid
flowchart TD
  MAIN[main.ts] --> APP[App.svelte<br/>router + store init + accent theme]
  APP --> ROUTER[router.ts]
  ROUTER --> READER[Reader pages<br/>Landing · Post · Archive · MapPage · Search]
  ROUTER --> ADMIN[Admin pages<br/>Login · PostList · PostEditor · Users · Settings · ImageLibrary]
  READER --> CARD[PostCard] --> BR[BlockRenderer]
  READER --> TRACK[track/<br/>TrackMap · ElevationProfile · TrackStats · TrackDialog]
  BR --> BLOCKS[Title/Subtitle/Paragraph/Image/Gallery/Quote/Divider]
  ADMIN --> ED[editor/<br/>BlockEditor · MetadataSidebar · TrackPanel · ImagePicker · MapPicker · UploadProgress]
  READER & ADMIN --> API[lib/api.ts]
  ED --> API
  API -->|fetch + cookie + X-CSRF-Token| BE[(Backend API)]
```

- **`lib/api.ts`** — single typed client over `fetch` (credentials included,
  CSRF header on mutations, `ApiError` carrying the parsed body for 409 etc.).
- **Stores** (`lib/*.svelte.ts`) — `auth` (current user, `me()` on boot) and
  `settings` (branding; `App.svelte` mirrors `accentColor` onto `--accent`).
- **Block renderers** (`blocks/`) — one component per block type behind
  `BlockRenderer`; reused by reader and editor preview.
- **Editor** (`admin/editor/`) — `BlockEditor` (▲/▼ reorder only, insert,
  delete), `ImagePicker` (paginated browse, filename filter, orphans toggle,
  upload via SSE), `MapPicker` (Leaflet click + Nominatim search),
  `UploadProgress` (consumes the upload SSE channel). `PostEditor` autosaves
  through `lib/autosave.ts` (2 s idle / 15 s cap, fire-time payload, single-flight
  + trailing coalesce); a new post is created on first valid autosave and the
  URL is swapped to its edit route via the router's `replace`.
- **List views** — reader lists (Landing, Archive, next-post lookup) and the
  admin "Beiträge" page consume lightweight head/summary projections (no
  `blocks`). Archive is a **multi-open** accordion grouping the heads by
  **Reise / Land / Jahr** client-side (one request, instant regroup), closed by
  default, with per-mode open-state + the active grouping persisted to
  `sessionStorage` (`fw-archive-v1`, zod-validated on hydrate; `lib/archiveState.svelte.ts`)
  and bulk expand/collapse; a `?reise=<tripId>` hash query deep-links straight to
  a trip (opened in Reise mode). The single Post page sourced that link
  (`Reise: <name>`) and offers **bidirectional** prev/next neighbours; MapPage
  filters markers by Reise. Landing leads with a single centered editorial hero.
- **Reader images** — the single-post `images` dimension sidecar drives
  orientation-aware rendering: portrait body images render narrow/centered at
  their natural ratio (never cropped), and galleries pack into an order-preserving
  shortest-column **masonry** (`lib/masonry.ts`, reactive 3/2/1 columns by
  breakpoint). Both reuse `Photo`'s global `.photo`/`.frame` classes via inline
  `aspect-ratio` rather than modifying the framed `Photo` primitive.
- **GPS tracks** (`components/track/`, `lib/track/`) — `TrackMap` fetches
  `/api/public/posts/:id/tracks` lazily and draws a static Leaflet map (topo
  tiles with OSM fallback, `lib/track/tiles.ts`), the SVG `ElevationProfile` and
  `TrackStats`. `TrackDialog` is the enlarged view (Lightbox pattern, z-index
  2000): follow toggle, profile hover/seek, replay and photo card with a leader
  line. The replay loop is a DOM-free controller (`lib/track/replay.ts`: timeline,
  gap skipping, 5 s photo hold) driven by `requestAnimationFrame`. The admin
  `TrackPanel` in `PostEditor` uploads GPX and previews the photo placement.
- **Routing/guard** — admin routes redirect to `/login` when unauthenticated;
  the editor reaches images/galleries through a Promise-based picker bridge.
  `lib/navGuard.ts` confirms in-app departures while edits aren't yet autosaved.
- All UI strings are German, inline (no i18n framework). Pure helpers
  (`plaintext`, `dates`, `archive`, `posts`, `nominatim`) are unit-tested;
  components use `@testing-library/svelte`. Leaflet is mocked in component tests.
