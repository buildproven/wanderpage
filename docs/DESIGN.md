# Wanderpage detailed design

Third level of the V-model: each design unit specifies the behavior, data, and algorithm of a small group of source files that realize an
[architecture component](ARCHITECTURE.md). A unit's **Code** field is authoritative: every listed file carries a matching `@design` tag and
every source file belongs to exactly one unit. **Unit** tests verify each unit's rules; `pnpm trace` enforces all of this.

## Photo ingest and analysis

### DES-PHOTO-INGEST Discover, hash, and read photos

`discoverPhotos` walks the folder recursively and returns a sorted list of files whose extension is `.jpg .jpeg .png .webp .heic .heif`.
`ingestPhotos` processes four files at a time. For each file it computes a SHA-256, derives the id `u-<12 hex>`, and reuses a cached record
(`<hash>-photo-v1.json`) unless `force` is set. Otherwise it decodes the file (macOS `sips` converts HEIC/HEIF when the image library
cannot), writes a 512 px JPEG analysis copy to the cache, reads capture time, camera model, and GPS with `exifr` from the original
read-only, scores quality, computes the perceptual hash, and records rejection reasons for frames under 640×480 or with exposure < 12. A
file that cannot be read is skipped and reported through `onProgress`; the run continues. Originals are only ever opened for reading.
`types.ts` defines `PhotoRecord`.

- **Realizes:** ARCH-INGEST
- **Code:** lib/photos/ingest.ts, lib/photos/types.ts

### DES-PHOTO-SCORE Technical quality and perceptual hash

`technicalScores` downsamples to 128 px and computes luminance, saturation, a Laplacian sharpness estimate, contrast (luminance deviation),
exposure (distance of mean luminance from 128), clipping, resolution, and noise, each clamped to 0–100, then a weighted `overall`
(sharpness .25, exposure .20, contrast .15, resolution .15, color .10, clipping .10, noise .05). `perceptualHash` is a 64-bit difference
hash of a 9×8 grayscale thumbnail; `hammingDistance` counts differing bits.

- **Realizes:** ARCH-INGEST
- **Code:** lib/photos/scoring.ts

### DES-PHOTO-DUP Exact and near duplicates

`groupDuplicates` marks any later photo with a SHA-256 already seen as `duplicateOf` the first with the reason "Exact duplicate". For the
rest it compares perceptual hashes pairwise and assigns a shared `cluster-N` id when the Hamming distance is ≤ 7.

- **Realizes:** ARCH-INGEST
- **Code:** lib/photos/duplicates.ts

## Curation

### DES-SELECT-EDIT Editorial selection

`targetCount = min(input, max(18, min(maxPhotos, round(input × 0.12))))`. `selectPhotos` drops photos that already have rejection reasons;
in `exclude` mode it also drops any photo with `containsPeople` and drops every photo lacking semantic analysis ("People-safety analysis is
unavailable"). Eligible photos are ranked by a weighted score (technical .30, aesthetic .30, story .20, uniqueness .10, landmark or
emotional value .10; technical only without analysis), taken best first up to the target while skipping a photo whose similarity cluster is
already represented, and finally ordered by capture time. Every photo gets a reason string. The hero is the top-scoring selected photo; if
nothing remains it throws "No publishable photos remain…".

- **Realizes:** ARCH-CURATE
- **Code:** lib/selection/select.ts

## Vision and narrative

### DES-VISION-SHEET Contact sheets and analysis schema

`buildContactSheet` composes up to sixteen labeled thumbnails into one 4×4 JPEG so one model call covers many photos. `ContactSheetAnalysisSchema`
(Zod) defines the per-photo semantic record (category, aesthetic/story/uniqueness/landmark/emotional scores, `containsPeople`, caption
seed, possible locations). `requireCompleteContactSheetAnalysis` throws unless the response has exactly one entry per supplied id — no
missing, duplicate, or unexpected ids.

- **Realizes:** ARCH-VISION
- **Code:** lib/ai/contact-sheet.ts, lib/schemas/analysis.ts

### DES-VISION-PROVIDER AI providers and retry policy

`AIProvider` exposes `analyze` and `narrate`. `OpenAIProvider` calls the configured vision and writer models with Structured Outputs and a
system prompt that forbids identifying people or inferring identity, relationships, or sensitive traits. `MockAIProvider` returns
deterministic output for the demo and offline tests. `retry` makes up to three attempts and retries only rate limits (429) and 5xx/network
errors; any other client error is thrown immediately.

- **Realizes:** ARCH-VISION
- **Code:** lib/ai/provider.ts

## Place

### DES-PLACE-INFER Destination inference and coordinate rounding

`inferDestinations` groups GPS-bearing photos that lie within 25 km of a cluster's first photo, averages each cluster, and queries
Wikipedia geosearch with a descriptive user agent. It accepts the nearest entity only within 500 m (confidence 0.82 + 0.02 per photo, at
most 0.98); otherwise the destination is the generic `Region N` with confidence 0.5. `roundedCoordinate` rounds to one
decimal (approximate, ≈ 11 km) or two decimals (precise, ≈ 1 km). Raw GPS stays on the `PhotoRecord` and is never copied to a manifest.

- **Realizes:** ARCH-PLACE
- **Code:** lib/location/infer.ts

### DES-PLACE-ENRICH Sourced enrichment

`enrichDestination` returns an intentionally unlabeled introduction below confidence 0.55 and uses "the surrounding region" instead of the
name below 0.8. Otherwise it fetches the Wikipedia summary (first sentence as introduction, next two as facts, each with a `sourceId` and a
cited source) and an optional Open-Meteo historical temperature range. Any HTTP or parse failure resolves to an introduction that says
external context was unavailable, so the page remains photo-led.

- **Realizes:** ARCH-PLACE
- **Code:** lib/enrichment/providers.ts

## Pipeline

### DES-PIPE-RUN Pipeline orchestration

`runTrip` runs discover → ingest → analyze → locate → select → write → enrich → publish → report → complete, emitting `onProgress` with a
stage, a percentage, and a message. Demo mode copies and validates the bundled demo manifest and assets. Strict people exclusion without a
key throws before any work. Without a key a real run uses the deterministic provider as a **basic edit**: it announces this through
`onProgress` and the console and records `provider: "deterministic-mock"` in the run summary and report. The location privacy mode is applied while the
manifest is assembled: `hidden` removes destinations, route, captions, categories, and clues; `broad` keeps region-level names without
coordinates or evidence; `approximate` and `precise` publish rounded coordinates. A photo's vision caption seed (which can name a place) is used as a caption fallback only in `approximate` and `precise` modes. The
manifest is validated by the shared schema before anything is written. A saved (non-dry) run copies `report/` to `reports/<slug>/` and
writes the selection reasons of the draft's photos, with the manifest's `generatedAt`, to `.trip-output/reasons/<slug>.json`, so a
later run that overwrites `selection.json` does not lose them for `get_draft`.

- **Realizes:** ARCH-PIPELINE
- **Code:** lib/pipeline/run.ts

## Publishing

### DES-PUB-SCHEMA Trip manifest schema

`TripManifestSchema` (Zod, `schemaVersion: "1.0"`) is the single contract between the pipeline, local store, hosted store, and renderer. It
carries title, narrative, theme, destinations with optional rounded coordinates, route, chapters, photos (three sources and alt text),
cited sources, and the `published` flag (default `true` for legacy manifests).

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/schemas/trip.ts

### DES-PUB-IMAGES Metadata-free responsive derivatives

`publishPhoto` auto-rotates the working image and writes three WebP derivatives (1800, 900, 420 px, quality 80/78/76) plus a 24 px blur
placeholder. `sharp` drops metadata by default, so none of EXIF, XMP, or IPTC is written. `outputBytes` sums file sizes for the budget.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/publishing/images.ts

### DES-PUB-PRIVACY Static artifact privacy scan

`validateStaticExport` walks the artifact. Every image must have no EXIF/XMP/IPTC; every text file (`html js json txt css xml`) must not
match a forbidden pattern (a `/Users/` or `\Users\` path, `.trip-output`, `.trip-cache`, `OPENAI_API_KEY=`, `VERCEL_TOKEN=`) or contain a
configured secret. `privacy-check.ts` runs it against `out/` and exits non-zero with every finding. `deployAfterPrivacyScan` is the single deploy
gate: it runs the scan (with `configuredSecrets()` from the environment unless the caller passes secrets) and calls the deployer once only
when there is no finding; otherwise it returns the findings and deploys nothing. Callers raise `PrivacyScanError`, which lists every finding.
When the folder to deploy does not exist (the export writes no `out/site/` while no story is published), it throws `MissingSiteError` before
the scan, naming the folder and the next step (publish a story, rebuild, deploy again), and deploys nothing.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/publishing/privacy.ts, scripts/privacy-check.ts

### DES-PUB-REPORT Local decision report

`writeReports` writes `photo-analysis.json` (hash, size, capture time, camera, scores, duplicate cluster — never file paths or GPS),
`location-analysis.json`, `selection.json` (selected ids, rejected reasons), `run-summary.json`, and `report/index.html` under
`.trip-output/`. The report is local only and is excluded from the export by `DES-PUB-PRIVACY`.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/publishing/report.ts

### DES-PUB-STORE Local draft store and publication state

`writeTrip`, `getTrip`, `listTrips`, `deleteTrip`, and `setTripPublished` read and write `data/trips/<slug>.json` through the schema.
`setTripPublished` flips only the `published` flag. `syncPublishedAssets` builds `public/trip/generated` from the private `.trip-assets`
of published trips only, in a fresh directory that replaces the old one by rename with rollback, and fails if a published trip lacks its
assets. `removeTripAssets` deletes one trip's private assets. `normalizeDraft` (`draft.ts`) is the draft check every editor (Studio and
MCP) applies before writing: at least one photo, no duplicate photo, a hero that is in the story (else the first photo), and chapters,
route points, and destination links that point only at what remains.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/trips/publish.ts, lib/trips/assets.ts, lib/trips/draft.ts

### DES-PUB-SLUG Readable unique page names

`tripSlug` normalizes the title (NFKD, strip accents, lowercase, hyphenate, ≤ 72 chars, fallback `untitled-trip`). `availableTripSlug`
tries the base name, then base-year, then base-2…99, and accepts a candidate only if it is free or already holds the same trip (same title,
dates, and photo ids), so a re-run updates its page and a different trip gets a different page.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/trips/slug.ts

### DES-PUB-EXPORT Atomic static export

`static-export.ts` builds the static site in an isolated workspace that excludes hosted routes and hosted-only components, then `replaceStaticOutput` swaps it
into `out/` by renaming the previous artifact aside and restoring it on failure. `recoverStaticOutput` restores a preserved artifact if an
interruption left `out/` absent and removes swap residue. `runStaticExport` runs that script with the project's own `tsx` through `node`, so no
package manager has to be on PATH.

`out/` is the whole export and Studio loads from it, so it also holds `studio.html`, `demo.html` and the demo-trip images. Before the swap,
`writeShareableSite` copies the staged export into `out/site/` and leaves out `studio`, `demo`, their `.html` and `.txt` files, and `trip/demo`.
`out/site/` is the folder to host: it holds the user's story and no Studio or demo page. Studio and the README name it. The swap replaces `out/`
and `out/site/` together. `replaceStaticOutput` writes `out/site/` only when a manifest under `data/trips` is published: with none, the home
page is the product page, which links to `/demo` and loads `/trip/demo` images that the site leaves out, so the swap leaves no `out/site/`.

- **Realizes:** ARCH-PUBLISH
- **Code:** lib/static-output.ts, lib/static-export-run.ts, scripts/static-export.ts

## Studio

### DES-STUDIO-SERVER Studio HTTP server

`createStudioServer` binds 127.0.0.1 and serves `/api/status`, `/api/folders/pick`, `/api/trips`, per-trip publish/unpublish/delete and
assets, `/api/jobs` (create, poll), `/report/<slug>`, and the static project output. It rejects any request whose `Host` is not `127.0.0.1:<port>` or `localhost:<port>`, or whose `Origin` (when present) is not the same, validates job bodies with Zod (absolute readable directory, people mode, privacy `hidden|broad|approximate|precise`, 12–60 photos), allows one
active job, keeps the last jobs in memory, and returns the selection, rejected reasons, and report link. After a job and after every
publish, unpublish, or delete it runs `runStaticExport` (the shareable site in `out/` — not the hosted build), scans `out/` with
`validateStaticExport`, and restores the previous draft and site if the build or scan fails. Static serving resolves paths
under `out/` and refuses traversal.

- **Realizes:** ARCH-STUDIO
- **Code:** lib/studio/server.ts, lib/studio/types.ts

### DES-STUDIO-ENV Environment loading

`loadStudioEnvironment` reads `.env.local` then `.env`, or the file named by `WANDERPAGE_ENV_FILE`, never overriding a real shell value but
replacing a blank placeholder. Values are never logged.

- **Realizes:** ARCH-STUDIO
- **Code:** lib/studio/environment.ts

### DES-STUDIO-UI Studio interface

`Studio` is the single-page client: folder choice, people and map-precision controls, photo budget, live progress, the selected edit with
rejected counts, the draft docket (edit, publish, unpublish, delete), and a persistent privacy footer ("No identity recognition · No exact
GPS · Originals untouched"). It surfaces a failed edit instead of hiding it.

- **Realizes:** ARCH-STUDIO
- **Code:** components/Studio.tsx, app/studio/page.tsx

## Site

### DES-SITE-STORY Story renderer

`Story` renders hero, chapters with five layouts, a gallery lightbox (keyboard: Escape/arrows/Space, touch swipe, play/pause slideshow every 4 s, scroll lock), a route summary, sources, and a
"how it was made" section; it respects reduced motion. `assets/static-trip-page.tsx` statically generates one page per published local
manifest during export, and `/demo` renders the bundled demo with product context. `lib/share-metadata.ts` adds Open Graph and Twitter
link-preview tags from already-public manifest fields; the hero image is included only when `WANDERPAGE_SITE_URL` gives an absolute origin.
`app/print.css` makes the story print cleanly (no nav or lightbox, chapters not split across pages).

- **Realizes:** ARCH-SITE
- **Code:** components/Story.tsx, assets/static-trip-page.tsx, app/demo/page.tsx, lib/share-metadata.ts

### DES-SITE-LANDING Landing page and layout

`Landing` explains the product, links to the demo, and states the privacy promises; `layout.tsx` sets metadata and system font stacks, and
`page.tsx` renders the landing page. It has no link to `/create`; one "Use it in Claude" section gives the plugin steps: connect the
Wanderpage plugin in claude.ai, say "make a trip page from my photos", open the upload link, publish, download the ZIP (BUI-2148).

- **Realizes:** ARCH-SITE
- **Code:** components/Landing.tsx, app/page.tsx, app/layout.tsx

### DES-SITE-META Link previews, site icons and copyright

`lib/site-meta.ts` holds the hosted origin, the 1200 × 630 JPEG product card (`public/og-image.jpg`) and the icon set. The root layout links
`favicon.ico` (16/32/48), `favicon.svg`, `apple-touch-icon.png` (180) and `site.webmanifest` (with `icon-512.png`) and sets `theme-color`,
for every page including the export. Each hosted product page (`/`, `/privacy`, `/terms`, `/demo`) sets a canonical URL and Open Graph plus X tags with
the product card through `hostedPageMetadata`; a hosted published story (`/s/<slug>`) uses `hostedStoryMetadata`, whose only image is the
story's cover photo that the page already shows. `SiteFooter` prints "© 2026 BuildProven. All rights reserved." and links `/terms` and `/privacy` under every hosted page; the
export swaps in `assets/static-site-footer.tsx`, which renders nothing, because the shareable site is the owner's own content.

- **Realizes:** ARCH-SITE
- **Code:** lib/site-meta.ts, components/SiteFooter.tsx, assets/static-site-footer.tsx

### DES-SITE-HOME Home page of the shareable site

During export `assets/static-home-page.tsx` replaces `app/page.tsx`. It lists the published manifests: none shows the product `Landing`,
exactly one renders that `Story` at `/` (the story also stays at `/trips/<name>`), several render `StoryIndex`, a server-rendered list of cards
(hero photo as a background image with a text label, title, subtitle, link) in the order the drafts were made.

- **Realizes:** ARCH-SITE
- **Code:** assets/static-home-page.tsx, components/StoryIndex.tsx

## Command line

### DES-CLI-LAUNCH Launcher

`bin/wanderpage.js` first checks the Node.js version (`nodeVersionProblem`; older than 24 prints the fix and exits 1). For the six agent
commands it runs the packaged `tsx` directly with the package's tsconfig (no project, any directory) and propagates the contract's exit
code. Otherwise it prints three numbered steps: (1) copies the package into an empty target, skipping the names in `notCopied` (build,
cache, git, CI, `pnpm-workspace.yaml`, `db`, `workflows`, `proxy.ts`, `next.config.ts`) and rewrites `package.json` with `localEdition` — runtime
dependencies minus the hosted-service packages, only `typescript` and the `@types/*` build types as dev dependencies, and only the user-facing
scripts (including `mcp`, so the project can start the local MCP server); (2) runs `npm install --no-audit --no-fund --loglevel=error`, which ships with Node; (3) starts Studio with `node` and the project's
`tsx`, exiting cleanly on SIGINT/SIGTERM. An existing Wanderpage project (its `package.json` has this package's name) at an older version is refreshed: the shipped files and
`package.json` are copied over it again (never `data/trips` or `.env.local`), files the earlier copy shipped that this version does not are
removed (from the recorded `.wanderpage-files.json`, or, for a project from an older launcher, from the shipped code folders
`shippedCodeFolders` only), and `npm install` runs, so an old project gains new files such as `mcp/server.ts`. `package.json` keeps the old
version (or `0.0.0-setup-incomplete` for a new project) until `npm install` succeeds, so a failed install is retried on the next run. A
project newer than the launcher (`compareVersions`) is never downgraded: it is used as it is, with a pointer to `@latest`. A project on the
launcher's version is reinstalled when `.wanderpage-install-pending` is present (an install was interrupted) or when neither the
`node_modules/.wanderpage-installed` marker nor every declared dependency folder is there. A folder with no Wanderpage `package.json` is
never refreshed. `.env.local` is
seeded from `.env.example`. A missing API key is announced as a basic edit. `private.ts` and `studio.ts` build the static interface, open the
browser, and listen on 127.0.0.1; the double-click macOS launcher needs only Node.

- **Realizes:** ARCH-CLI
- **Code:** bin/wanderpage.js, bin/local-edition.js, bin/local-edition.d.ts, lib/launched-directly.ts, scripts/private.ts, scripts/studio.ts

### DES-CLI-INSTALL One-line installers

`install.sh` (POSIX `sh`, run as `curl -fsSL …/install.sh | sh`) and `install.ps1` (`irm …/install.ps1 | iex`) sit beside the package and are
not part of the npm package. Both do the same: use a Node.js 24+ (the floor `nodeVersionProblem` enforces) with `npx` already on PATH; else
reuse a private copy from an earlier run; else download one. The download reads `SHASUMS256.txt` from nodejs.org's `latest-v24.x` folder
(`WANDERPAGE_NODE_BASE_URL` replaces the host for tests), picks the `.tar.gz` (macOS, Linux; x64 or arm64) or `.zip` (Windows) for this
platform, compares its SHA-256, and only then unpacks it to `~/.wanderpage/node-v<version>-<platform>` (`WANDERPAGE_HOME` overrides the
folder). A mismatch, a missing platform build, or a failed download prints one plain sentence and starts nothing; the temporary files are
removed without recursive deletes. The private Node.js is put in front of PATH, with `npm_config_cache` set inside the private folder, only for
the `npx --yes @buildproven/wanderpage "$@"` it then runs; profiles, the user or machine PATH, and the registry are never touched. The shell
script runs inside `main()` so a truncated download cannot run half a script, and starts the launcher with stdin from `/dev/null` so the piped
script is not read by it. `irm | iex` runs in the user's own session, so the PowerShell script runs everything inside `& { … } @args` (its error preference, variables, and functions end with it), saves `PATH` and the two npm settings before changing them and restores them in `finally`, and never calls `exit`, which would close the user's window. The launcher
(`bin/wanderpage.js`) is the only traced code: the scripts hand off to it and use its plain `node` and `npm` commands.

- **Realizes:** ARCH-CLI
- **Code:** bin/wanderpage.js

### DES-CLI-TRIP Trip and publish commands

`trip.ts` validates `--people` (required unless `--demo`), `--max-photos` (integer 12–60), and `--privacy`
(`hidden|broad|approximate|precise`, default `approximate`) before
calling `runTrip`. `trip-publish.ts` lists, publishes, and unpublishes by slug and re-syncs assets. `--deploy` runs the static export (`runStaticExport`) and `deploy.ts` creates a Vercel preview
of `out/` on explicit request.

- **Realizes:** ARCH-CLI
- **Code:** scripts/trip.ts, scripts/trip-publish.ts, scripts/deploy.ts

### DES-CLI-AGENT Agent contract

`wanderpage.ts` parses the sub-command and flags and calls `lib/automation/local.ts`, which returns `{contractVersion: "wanderpage/v1",
operation, ok, data, receipt}` or an error envelope, with exit codes 0 / 2 invalid arguments / 3 policy or validation / 4 missing target /
10 unexpected. The workspace is the canonical real path of the current or `--workspace` directory; slugs must match
`^[a-z0-9]+(?:-[a-z0-9]+)*$`; symlinked drafts are rejected. `validate` returns the SHA-256 manifest digest and asset-tree digest;
`publish` recomputes both and re-runs the privacy checks before flipping the flag; `inspect`, `list`, `show`, and `validate` never write.

- **Realizes:** ARCH-AGENT
- **Code:** lib/automation/local.ts, scripts/wanderpage.ts

### DES-MCP-TOOLS MCP draft tools

`mcp/server.ts` registers `inspect_photos`, `create_draft`, `get_draft`, and `list_drafts` with `z.strictObject` input schemas and turns
any thrown error into an MCP tool error (`isError`). Their logic lives in `lib/automation`: `inspectPhotos` (`local.ts`) counts photos
and reads EXIF for GPS and capture dates without writing; `createDraft` (`draft-tools.ts`) validates the folder, runs `runTrip` one run
at a time (runs share `.trip-output/`), defaults the maximum to 36 like `pnpm trip`, and returns the slug and a summary whose
`selectedPhotos` is the count actually selected (with a note when it exceeds the requested maximum). After each run it saves the
per-photo selection reasons to `.trip-output/reasons/<slug>.json` with the manifest's `generatedAt`; `draftWithReasons` reads the draft
through `readDraft` (slug grammar, no symlinks) and joins those reasons only when `generatedAt` matches (a later draft under the same
slug ignores the old record), falling back to `.trip-output/selection.json` only when that run selected every photo of the draft,
else `null`.

- **Realizes:** ARCH-MCP
- **Code:** lib/automation/draft-tools.ts

### DES-MCP-PUBLISH MCP edit, preview, and publish tools

`mcp/server.ts` also registers `edit_draft`, `preview_draft`, and `publish_site`; their logic lives in
`lib/automation/publish-tools.ts`. Edits and publishes share the `createDraft` queue (`exclusive`), so they never interleave with a
pipeline run. `editDraft` refuses a published draft and an empty change set, checks that every named photo is in the draft, that the
hero is not also removed, and that no caption targets a removed photo, then runs `normalizeDraft` and writes the draft with `writeTrip`;
any refusal throws before the write. `previewDraft` reads the draft through `readDraft`, maps each photo's `srcMedium` to
`.trip-assets/<slug>/<id>-medium.webp` (through `assertPrivatePath`: no symlinks, no escape), tiles 16 photos per sheet with
`buildContactSheet` in a temporary directory, and returns the JPEG sheets as MCP image content. It checks every photo but builds at most
`maxPreviewSheets` (8) sheets, about 12,800 image tokens, so a preview stays under claude.ai's 20 images per message and Claude Code's
25,000-token MCP output limit; when photos follow that page it adds `omittedPhotos` (their count; they end `photoIds`) and `nextPage`, and the
tool's optional `page` argument returns them. `publishSite` revalidates the draft
(`validateDraft`, writes nothing), sets it published, builds `out/` and its shareable copy `out/site/` (`runStaticExport` by default), and calls
`deployAfterPrivacyScan` on `out/site/` (the folder `scripts/deploy.ts` deploys; Studio and the demo stay out of it) with an optional
hosting step (none by default: `out/site/` is the shareable site), and returns that path. Any later failure, a scan finding included, restores the
original manifest, re-syncs the published assets, and rebuilds `out/` before the error is returned. `publish_site` passes the call's
`_meta.progressToken` and `ctx.mcpReq.notify` to `publishSite`, which sends `notifications/progress` (progress 0, 1, and 2,
total 3, messages from `publishStages`) before the export, the privacy scan, and the deploy step; the deploy notification is sent from inside the
scan-gated deploy callback, so a failed scan sends none. Without a token it sends nothing. A stage notification that cannot be sent fails the
publish and triggers the same rollback. While the export, the deploy, or the rollback's rebuild runs, a heartbeat repeats every
`publishHeartbeatMs` (10 s) with a rising fractional progress; a heartbeat that cannot be sent is dropped, so it never stops a rollback.

**Publish time (BUI-2518).** The real static export of this repository (demo story only) took under 8 s on an Apple silicon Mac on
2026-12-23, against the MCP client SDK's default 60 s tool-call timeout; measure it again with
`WANDERPAGE_MEASURE_PUBLISH=1 pnpm vitest run tests/mcp/publish-timeout.test.ts`. A larger site takes longer. The heartbeat keeps a client
that resets its timeout on progress waiting. Whether Claude Desktop does so is not confirmed, so the known limit for such a client is one
timeout window for the whole call.

- **Realizes:** ARCH-MCP
- **Code:** lib/automation/publish-tools.ts

## Hosted creator

### DES-WEB-HTTP Hosted HTTP helpers and request proxy

`proxy.ts` generates a per-request nonce and sends a strict Content-Security-Policy (self-only, nonce plus strict-dynamic scripts, no
frames, no objects), and renews the owner cookie on document routes, except on `/upload/*` and while the `wanderpage_owner_ttl=link`
marker cookie is present, so a cookie set by an upload link keeps its 1-hour lifetime. A request for the retired `/create` (with or without a
trailing slash) gets a 308 redirect to `/` before any of this, so it sets no cookie. `http.ts` maps `StoryServiceError` codes to HTTP statuses, maps
missing-configuration messages to a 503 `CONFIGURATION_ERROR`, and always sends `Cache-Control: private, no-store`. `blob-response.ts`
returns the raw client-token payload the Blob SDK expects. `dto.ts` removes the IP-derived admission key from every story response.

- **Realizes:** ARCH-WEB-EDGE
- **Code:** proxy.ts, lib/web/http.ts, lib/web/blob-response.ts, lib/web/dto.ts

### DES-WEB-SESSION Owner session and request guards

The owner cookie is `httpOnly`, `sameSite=lax`, `secure` in production, and lasts 30 days; only its HMAC hash is stored.
`assertInitialRequest` requires a same-origin `Origin` and JSON content type; `assertMutationRequest` additionally requires a constant-time
match of the CSRF header to the session token. `admissionKey` HMACs the trusted client address with a dedicated pepper and refuses to run
without both. `consent.ts` is the one source of the consent: `currentDisclosureVersion` names the disclosure version and
`uploadConsentText` is the wording every hosted upload page shows (`DraftControls` and the upload link page import it, so the two never differ).

- **Realizes:** ARCH-WEB-EDGE
- **Code:** lib/web/session.ts, lib/consent.ts

### DES-WEB-UPLOAD Upload admission

`UploadService.reserve` checks ownership, the 6–60 photo and 25 MiB / 500 MiB ceilings from `limits.ts`, allows active uploads in only one
story per owner, and returns an application-owned path and a short-lived token request. `authorize` re-checks the path and owner. `confirm`
verifies the uploaded bytes by signature (`detectImageType`: JPEG, PNG, WebP) and size, never by declared content type, and refuses
confirmation after generation starts. The three upload routes expose these to the browser. `photo-upload.ts` (`uploadPhotos`) is the
one browser-side upload, used by `DraftControls`: it reserves each file, sends it to private Blob through
`/api/uploads`, and reports each stored photo.

- **Realizes:** ARCH-WEB-UPLOAD
- **Code:** lib/web/upload-service.ts, lib/web/limits.ts, lib/web/photo-upload.ts, app/api/uploads/route.ts, app/api/upload-reservations/route.ts

### DES-WEB-STORY Story service and routes

`StoryService` creates sessions and stories only with the current consent versions and within per-owner and daily admission limits;
authorizes every read by owner session (reads fail once deletion starts); queues exactly one run per story after a confirmed upload,
binding the run to the admitted source set; rejects duplicates and generation when disabled (`assertGenerationOpen`), judged per session
kind (BUI-2136): `WANDERPAGE_GENERATION_ENABLED=true` admits every session, and while it is off an `owner` session is still admitted
unless `WANDERPAGE_OWNER_GENERATION_ENABLED=false`, and a `public` session (the anonymous web creator) is refused at create, upload reserve,
upload authorize and queue; the daily and per-story limits bind both kinds. An `owner` session is the session of a signed-in hosted MCP
account, not only of the one owner: with `WANDERPAGE_SIGNUP=open` (BUI-2215) every signed-in GitHub account gets one, so
`WANDERPAGE_SIGNUP` and `WANDERPAGE_OWNER_GENERATION_ENABLED` govern those accounts and `WANDERPAGE_GENERATION_ENABLED` governs only the
anonymous creator, so opening signup never reopens anonymous creation; saves title edits
with a version check that rejects stale edits; retries failed runs while sources remain; and publishes only finalized drafts. The
owner's own Claude curates the page (BUI-2205), with no AI call on the server: `listCurationPhotos` (the `get_photos` tool) returns a
cursor page of small WebP previews of the story's uploads, at most 10 photos and `curationPageBudget` bytes a page, each with its photo ID,
capture date and a place no finer than city level (none in a story that hides location, and never exact GPS), and `saveCuration` (the
`save_curation` tool) stores the photos, captions, title and text Claude chose as the private draft. It refuses a call without
`namesNoPerson: true`, an unknown or repeated photo ID, and, in a story that excludes people, a photo not marked `containsPeople: false`,
before it stores anything; it only resizes the chosen photos, builds the manifest and applies the same privacy validation as any hosted
draft. Its run carries the processor revision `claude-v1` (`curationRevision`), which `queueRun` leaves out of the session, client and
global generation limits, so a curation never spends them. Both read and save only a story that is uploading or failed, before its
sources expire; a curation build that made no progress for `curationLeaseMs` (5 minutes) is failed and may be saved again. Types and the
`StoryRepository` interface live in `types.ts`; `confirmedPhotoCount` counts a read story's confirmed uploads; `runtime.ts` builds the singleton service; the four story routes are thin adapters.

- **Realizes:** ARCH-WEB-STORY
- **Code:** lib/web/story-service.ts, lib/web/types.ts, lib/web/runtime.ts, app/api/stories/route.ts, app/api/stories/[storyId]/route.ts, app/api/stories/[storyId]/generate/route.ts, app/api/stories/[storyId]/publish/route.ts

### DES-WEB-STORE Repository implementations

`NeonStoryRepository` implements `StoryRepository` over `@neondatabase/serverless` with transactional claims, leases, tombstones,
version-checked writes, and PostgreSQL `bigint` handling; `MemoryStoryRepository` implements the same contract for tests and refuses to
be selected in production. SQL migrations in `db/migrations` are applied in numeric order. `owner_sessions.kind` (migration 0009) records
`public` or `owner`; existing rows default to `public`, the sessions bound in `mcp_owner_bindings` become `owner`, and an unknown value read
back is an error. `NeonUploadLinkStore` keeps `upload_links` (migration 0008) and `NeonDownloadLinkStore` keeps `download_links`
(migration 0010): each inserts only
id, story id and expiry, uses a link in one `UPDATE … WHERE used_at IS NULL AND expires_at > now()`, and the tombstone purge deletes a
story's links with its uploads and runs. `PostgresGrantStore` is the
`@buildproven/mcp-oauth` `GrantStore` for the hosted MCP sign-in: `claim` inserts into `oauth_grants` (primary key on the id) with
`ON CONFLICT DO NOTHING`, so a spent code or refresh token is claimed once, and first prunes expired rows so an expired id may be
claimed again. It connects on first use; a missing `DATABASE_URL` or any database failure rejects with a `GrantStoreError`, so the
authorization server answers 503 and issues no token.

- **Realizes:** ARCH-WEB-STORE
- **Code:** lib/web/neon-repository.ts, lib/web/memory-repository.ts, lib/web/grant-store.ts

### DES-WEB-MIGRATE Production schema migration runner

The Vercel build runs `scripts/migrate.ts` before Next.js. The runner changes a database only for a production Vercel build, prefers
`DATABASE_URL_UNPOOLED` over `DATABASE_URL`, connects through a Neon WebSocket session (a migration file holds several statements,
and Neon's HTTP mode documents one statement per query), and applies unrecorded SQL files by numeric prefix. Each migration and its timestamped
`schema_migrations` ledger row commit in one transaction. A database error rolls back the current file, identifies that file without
printing the connection string, and fails the build; non-production builds, and production without a database URL, explain that migration was skipped. A hand-migrated database
(tables, empty ledger) is refused until `MIGRATE_BASELINE` names the last file already applied.

- **Realizes:** ARCH-WEB-STORE
- **Code:** scripts/migrate.ts

### DES-WEB-PROCESS Hosted processing

`processStory` downloads the admitted private sources, runs the shared pipeline, and `applyLocationPrivacy` enforces the hosted mode.
`validateHostedStoryOutput` rejects raw coordinates, location text in `hidden` mode, secrets, local paths, unowned media references, and
derivatives that carry EXIF. `processStoryWorkflow` claims the run (idempotently), runs the steps, validates privacy before completion,
records a typed fatal failure, deletes failed derivatives, and deletes originals only after success.

- **Realizes:** ARCH-WEB-PROCESS
- **Code:** lib/web/processor.ts, workflows/process-story.ts

### DES-WEB-CLEANUP Retention and cleanup

`cleanupExpiredSources` deletes confirmed and abandoned sources after expiry but skips sources claimed by an active run and expires stale
runs first; leases are reclaimed after a worker dies. `cleanupExpiredPrivateStories` clears admission keys after 24 hours, expires idle
drafts after 30 days, finishes deletions, and purges tombstones after 30 days. `object-cleanup.ts` deletes exact database-owned prefixes
only. The cron route is protected by `CRON_SECRET`.

- **Realizes:** ARCH-WEB-LIFECYCLE
- **Code:** lib/web/object-cleanup.ts, lib/web/source-cleanup.ts, lib/web/story-retention.ts, app/api/cron/source-cleanup/route.ts

### DES-WEB-OPERATOR Operator takedown

`assertOperatorRequest` compares the bearer token to `WANDERPAGE_OPERATOR_SECRET` in constant time. The `DELETE` route applies the shared
key rate limit (returning retry guidance), hides the story immediately, and starts idempotent object cleanup.

- **Realizes:** ARCH-WEB-LIFECYCLE
- **Code:** lib/web/operator-auth.ts, app/api/operator/stories/[storyId]/route.ts

### DES-WEB-MEDIA Media delivery and published pages

The media route recomputes the sanitized filename and rejects a mismatch before touching storage, then streams a private derivative with
private cache headers. `loadHostedPublishedStory` validates the slug and fails closed when hosted storage is unconfigured. `/s/<slug>` and the hosted
`/trips/<slug>` route render a published story.

- **Realizes:** ARCH-WEB-DELIVERY
- **Code:** lib/web/published-story.ts, app/api/media/[storyId]/[filename]/route.ts, app/s/[slug]/page.tsx, app/trips/[slug]/page.tsx

### DES-WEB-UI Hosted creator interface

The Claude plugin is the only creator (BUI-2148): the browser creator and its `/create` page are removed, and `next.config.ts` (with
`proxy.ts` as a second guard) redirects `/create` (308) to `/`. `DraftControls` shows draft status, retry, title edit, publish, and revoke, and, while the story is uploading, the
upload consent text (`uploadConsentText` from `lib/consent.ts`, the same wording the upload link page shows) and a photo picker (JPEG, PNG, WebP, multiple) that uploads through `uploadPhotos` and shows the count stored from the
page; `/stories/<id>` is the private draft desk, which an upload link opens.

- **Realizes:** ARCH-WEB-UI
- **Code:** components/DraftControls.tsx, app/stories/[storyId]/page.tsx

### DES-WEB-PRIVACY Hosted privacy policy

`/privacy` is a page that `.claude-plugin/plugin.json` links as `privacyPolicyUrl`. It states the retention periods of the consent
text `uploadConsentText` in `lib/consent.ts` (source uploads expire after 24 hours and are deleted within 48 hours, an idle unpublished draft after 30 days, a
published story until unpublished or deleted), who can sign in with GitHub, each cookie by the name and lifetime that `session.ts` and
`upload-link.ts` export (the page repeats them, because shipped app code does not import `lib/web`, and its test fails if they differ) plus
the `wanderpage_oauth_nonce` sign-in cookie of `@buildproven/mcp-oauth`, that contact sheets go to OpenAI only when
`WANDERPAGE_GENERATION_ENABLED=true`, the people and GPS promises, and the two ways to delete a story. Who can sign in follows `WANDERPAGE_SIGNUP` (BUI-2215), read with
`signupMode` and the prefix `WANDERPAGE` on each request (the page imports no `lib/web` code, so it does not bundle the MCP server): by
default only the one owner can sign in and any other GitHub account is refused; with `open`, any GitHub account can sign in, each sees only
its own stories, and the page adds what is kept per account (the page says a keyed hash of the GitHub login; the hashed value is the token subject, `github:<id>` in open mode; and a private session that ends 30
days after last use) and the per-account limit of 3 stories and 3 generation runs in any 24 hours. The static export removes
`app/privacy`, because a user's own trip site has no server, sign-in or cookies.

- **Realizes:** ARCH-WEB-UI
- **Code:** app/privacy/page.tsx

### DES-WEB-TERMS Hosted terms of use

`/terms` names Vibe Build Lab LLC as the operator, says that photos and words stay the user's and that the user answers for what they
upload and publish, warns that AI choices and location hiding have limits, disclaims warranties, limits liability and names the governing
law. `SiteFooter` links it from every hosted page. The static export removes `app/terms` for the same reason as `app/privacy`.

- **Realizes:** ARCH-WEB-UI
- **Code:** app/terms/page.tsx

### DES-WEB-MCP Hosted MCP endpoint and sign-in

`/api/mcp` serves the hosted story tools over Streamable HTTP for Claude on the web, desktop and mobile; the logic lives in the private
folder `app/api/mcp/_hosted` (app code imports only from `app`, `components`, `lib` and `workflows`, the folders every build copies) and
the stdio entry (`mcp/server.ts`) is unchanged. Every request first passes `authorizeMcpRequest` from
`@buildproven/mcp-oauth` (prefix `WANDERPAGE`): no or an invalid token is a 401 whose `WWW-Authenticate` names
`resource_metadata="<origin>/.well-known/oauth-protected-resource"`, and a missing setting a 503 that names it. Who else is admitted
follows `WANDERPAGE_SIGNUP` (BUI-2215, `signupMode` of the package, read on every request): unset or `owner`, only the subject in
`WANDERPAGE_OWNER_SUBJECT` is served and another subject is a 403 before any owner session is bound; `open`, every valid token that names a
subject is served, without `WANDERPAGE_OWNER_SUBJECT`, and a token that names none is a 401; any other value is a 503 that names it. The
token subject differs by mode (`@buildproven/mcp-oauth` 0.3.0): in owner mode it is the owner's login as `OWNER_GITHUB_LOGIN` sets it, and
in open mode it is `github:<id>`, the immutable GitHub user id. `servedSubject` (`http.ts`) maps an open-mode subject that equals
`WANDERPAGE_OWNER_SUBJECT`, ignoring case, back to that setting; because the setting holds the owner's login and an open-mode subject never
does, the owner's open-mode subject gets a new owner session and does not see the stories bound in owner mode.
`/.well-known/oauth-protected-resource` publishes the MCP URL and the issuer; `/.well-known/oauth-authorization-server` and `/oauth/*`
(authorize, GitHub callback, token, register, jwks) are the package's `createOAuthServer` with `PostgresGrantStore`. On a subject's first
tool call, `HostedOwnerSessions` creates that subject's own owner session (kind `owner`) with the current consent versions and binds it in `mcp_owner_bindings`
(a keyed hash of the subject and the session id, insert-if-absent or compare-and-set, so concurrent first calls share one session). The
session secret is an HMAC of the owner-session key (`mcpSessionKey`: an HMAC of `WANDERPAGE_SESSION_PEPPER` under its own label, so no
extra secret), the subject and the session id: never stored or sent.
Later calls reuse the session while StoryService accepts it and bind a new one after retention expires, revokes or purges it. A reused
session made under an older consent version keeps its id and gets the current versions (`StoryService.acceptCurrentConsent`, only for an
owner session that is not revoked), so `create_story` does not fail after the disclosure changes (BUI-2800).
`list_stories` and `get_story` read through `StoryService.listOwnedStories` and `getOwnedStory` and return only id, title, status, photo
count, publish state, public path, dates and version; in owner mode a server built for another subject refuses every tool (the `caller`
check repeats the 403 of the token check), and in open mode it serves each subject's own session only. The write tools (BUI-2100)
add no business rule: `create_story` calls `StoryService.createStory` with the current consent versions and, when the per-account story
limit is reached, refuses with a message that names the limit (3 stories in any 24 hours) and when the next story can be created,
`start_generation` queues no run (BUI-2206): it reads the story and reports the draft `save_curation` built, and refuses by tool and story
name a story with no saved curation (no manifest, or not `draft` or `published`), `set_title` calls `updateStory` with the story's own privacy choices
and answers a stale version with the current one, `publish` and `unpublish` change one story and return its public URL (the request
origin plus `/s/<slug>`) or the private state, and `delete_story` runs `prepareDelete` and then the web route's `cleanupStoryObjects`.
`create_story` records the owner's upload consent, so the terms reach the owner there (BUI-2941): its description carries
`uploadConsentText` and asks for the owner's agreement before the call, and its result returns the same text as `uploadTerms`.
Their admission key, which StoryService counts limits by, is a keyed hash of the subject, since every MCP call arrives from Claude's
servers. `list_stories` and `get_story` report an uploading story's `photoCount` as its confirmed uploads. A chat attachment never
reaches the connector, so `upload_photos` (BUI-2095) refuses, by tool and story name, a story that is not uploading or another owner's
story, and otherwise records one `upload_links` row (id, story id, expiry, used time; no secret) and returns `uploadUrl`
(`<origin>/upload/<token>`), `expiresAt` (15 minutes) and `storyId`. `upload-link.ts` seals the token with AES-256-GCM under
`uploadLinkKey` (an HMAC of `WANDERPAGE_SESSION_PEPPER` under the label `upload-link`, as `mcpSessionKey`); it holds the link id, story
id, expiry and owner session secret. `GET /upload/<token>` shows the story title and a Continue button and never uses the link, so a
link preview cannot spend it. Continue posts the same URL: a same-origin form POST uses the link in one conditional update, sets the
owner cookie with the sealed secret (`httpOnly`, `secure` in production, `sameSite=lax`, 1 hour) and the `wanderpage_owner_ttl=link`
marker (same lifetime), and answers 303 to `/stories/<storyId>`, where the existing upload routes take the photos. A forged, tampered,
expired or used token, or a story or session that is gone, answers 410 with a short page and no cookie; a cross-origin or non-form
POST answers 403. The in-chat photo picker (BUI-2204) is an MCP App: `upload_photos` names the resource `ui://wanderpage/upload-photos.html`
(`text/html;profile=mcp-app`, `uploadPickerUri` in `upload-page.ts`, whose `_meta.ui` lets it connect only to this deployment and the Blob
API) in its `_meta` and returns the picker with the link in its result, and the link stays in the result as the browser fallback. The
picker's `POST /upload/<token>` is a `text/plain` JSON body (a CORS simple request, so the sandboxed app needs no preflight; the page's
forms are form-encoded, so the two never meet) with one photo's file name, content type and size. It reserves that photo through
`UploadService.reserve` under the link's owner session, with every limit of the upload routes, and answers a signed Vercel Blob PUT for
exactly that reservation; it does not use the link, so the browser link still works. The photo bytes go straight to private Blob, because
a function request body is capped at 4.5 MB and a photo can be 25 MiB. A bad link answers 410 and a body that is not valid JSON or not a
JPEG, PNG or WebP of at most 25 MiB answers 400. The static export removes `app/oauth`, `app/api`, `app/upload`, `app/download` and `app/.well-known` and never copies `mcp/`.

`get_photos` and `save_curation` (BUI-2205) let the owner's own Claude curate the page; they call `StoryService.listCurationPhotos` and
`saveCuration` (see DES-WEB-STORY) and add no business rule. `get_photos` takes a story ID and an optional cursor and answers one page of
WebP previews as image blocks, each after a line naming its `photoId`, with `peopleMode`, `locationPrivacy`, `total` and `nextCursor` in
the structured result; the owner's Claude calls it until `nextCursor` is null, looks at every photo, and calls `save_curation` with the
chosen photo IDs in page order, a caption for each, the title, intro text, an optional closing line, and `namesNoPerson: true`. It saves
the private draft with the processor revision `claude-v1`, which counts toward no generation limit, so `start_generation` then only
confirms it and `download_page` or `publish` follow.

`download_page` (BUI-2146) gives the owner the page's files, which a chat cannot receive from a connector. It refuses, by tool and story
name, another owner's story and a story that is not `draft` or `published` (no link), and otherwise records one `download_links` row
(migration 0010: id, story id, expiry, used time; no secret) and returns `downloadUrl` (`<origin>/download/<token>`), `expiresAt`
(15 minutes) and `storyId`. `download-link.ts` is the mechanism of `upload-link.ts` (both keep it in `sealed-link.ts`) with its own key label (`downloadLinkKey`, an HMAC
of the session pepper under `download-link`) and its own seal context, so an upload token never opens as a download token.
`GET /download/<token>` shows the story title and a Download button and never uses the link. Download posts the same URL (same-origin
form only, else 403): the server builds the archive first, so an image that cannot be read answers 503 and leaves the link unused,
then uses the link in one conditional update and answers `application/zip`, named for the public slug (the title as a slug for a
private draft). `page-archive.ts` holds `index.html` (the page's text, no script, theme colours accepted only as hex) and the large
derived WebP images under `images/`, read through private Blob by the story's own media names: never an original upload, a coordinate
or a capture time, and no file the page does not show. A forged, tampered, expired or used token, a story or session that is gone,
and a story that is no longer a draft or published answer 410 with a short page. The proxy renews no owner cookie on `/download/`.

The ZIP is sent as a streamed body; Vercel's 4.5 MB function response limit is documented as lifted for streaming functions, which
the first production download of a large story confirms.

`run_tool` (BUI-2220, `app/api/mcp/_hosted/tool-door.ts`) is the one stable door: `recordTools` wraps `registerTool` before the first
tool so every tool's name, description, zod schema and handler go into a registry; with no arguments `run_tool` lists them (not
`delete_story`), and with a name it validates the arguments against the registered schema and calls the registered handler, so the call
path and refusals are the tool's own. Its schema never changes, so tools added in later releases reach chats opened before them.

Request budget (BUI-2338, `app/api/mcp/_hosted/http.ts`): every `/api/mcp` request ends within `MCP_REQUEST_BUDGET_MS` (9 s), response
body included, so a stalled dependency gives an error that names what did not answer, not Vercel's 300 s function timeout. The token
check waits at most `JWKS_BUDGET_MS` (4 s) for the issuer's signing keys and answers 504 `server_error` naming
`WANDERPAGE_OAUTH_JWKS_URL`; one Neon query waits at most `NEON_QUERY_TIMEOUT_MS` (5 s, `lib/web/neon-repository.ts`) and fails with an
error that names Neon, never the SQL or its values. Each request writes one `mcp_request` JSON line to `console.info` with its HTTP
method, JSON-RPC method, tool name, status, duration and outcome (`answered`, `jwks_timeout`, `budget_exceeded` or `client_closed`), and
never a token, argument or result. The hosted server advertises `tools.listChanged` and `resources.listChanged` as `false`: serverless
instances share no event bus and the lists are fixed, and the SDK's default `resources.listChanged` let a `subscriptions/listen` stream
stay open with keep-alives until the function timeout.

The server serves the Wanderpage skill over MCP (BUI-2336 pilot), so a skill change ships with the server deploy, as tool changes do.
Spec: the MCP Skills extension, SEP-2640 (Final; <https://modelcontextprotocol.io/extensions/skills>, full text in
`modelcontextprotocol/ext-skills` `specification/beta/skills.mdx`), extension id `io.modelcontextprotocol/skills`: the server declares
`resources` and `extensions["io.modelcontextprotocol/skills"]`, answers `skills/list` and `skills/get` (entry: the `SKILL.md` URI, its
frontmatter verbatim, and every file with a `sha256:` digest and size), and serves the files through `resources/read`. Claude names the
skill `<server>:wanderpage` (Claude Code v2.1.331 or later, MCP revision 2026-07-28; at most 100 skills per server and 400 KB per skill).
SDK: `@modelcontextprotocol/server` 2.4.0 (`@modelcontextprotocol/server/ext/skills`, `SkillsExtension`) and, for hosts and tests,
`@modelcontextprotocol/client` 2.4.0 (`ext/skills`, `SkillsClient`, which checks each file's digest and frontmatter). `skill.ts` embeds
`skills/trip-page/SKILL.md` verbatim (app code reads no file outside the folders every build copies) and serves it as one skill,
`skill://trip-page/SKILL.md`, through a `SkillSource` whose entry the SDK's `skillEntry` builds; `createHostedServer` attaches the one
extension instance to every per-request server. A client without the extension sees the same tools, `run_tool` catalog and
`resources/list`; only `resources/templates/list` gains the `skill://` template. `tests/mcp/hosted-skill.test.ts` fails when the
embedded text differs from `SKILL.md`, so the plugin marketplace copy and the served copy never drift.

Tool-call counts (BUI-2377, `app/api/mcp/_hosted/usage.ts`) show whether people use the tools. Given a `ToolUsage`, `recordTools` wraps
each registered handler: when it returns, the call counts as `error` for an `isError` result and `ok` otherwise; when it throws, as
`error`. One upsert adds 1 to the `mcp_tool_usage` row (migration 0011: UTC `day`, registered `tool` name, `outcome` CHECK ok/error,
`count`; PRIMARY KEY (day, tool, outcome)), so it holds no subject, story, argument or result. A call through `run_tool` counts once (BUI-2760),
under the tool it ran (`error` too when its arguments fail that tool's schema); only a `run_tool` call that lists the tools or is refused
counts under `run_tool`. A call whose arguments the SDK refuses before the handler runs is not counted. The count is awaited, so a
serverless function does not stop before the write, on its own Neon deadline (`USAGE_QUERY_TIMEOUT_MS`, 1 s). A failed count is dropped:
the tool call returns its own result, and the first failure of a process logs one `mcp_tool_usage_failed` line. `GET /api/usage`
(`app/api/usage/route.ts`) answers the bearer of `USAGE_TOKEN` (compared in constant time) with `{ from, to, days: { <day>: { <tool>:
{ ok, error } } } }` for today (UTC) and the 29 days before it, `no-store`; no or another token, or no `USAGE_TOKEN` set, is a 401, and a
missing `DATABASE_URL` after the token check is a 503 naming it. A failed counts query (BUI-2760) is a 503 `{"error":"store_unavailable"}`,
`no-store`; the error message goes to `console.error` once and never into the answer, so a database URL cannot leak.

- **Realizes:** ARCH-WEB-MCP
- **Code:** app/api/mcp/route.ts, app/api/mcp/_hosted/http.ts, app/api/mcp/_hosted/oauth.ts, app/api/mcp/_hosted/owner-sessions.ts, app/api/mcp/_hosted/runtime.ts, app/api/mcp/_hosted/server.ts, app/api/mcp/_hosted/skill.ts, app/api/mcp/_hosted/tool-door.ts, app/api/mcp/_hosted/usage.ts, app/api/usage/route.ts, lib/web/sealed-link.ts, lib/web/upload-link.ts, app/api/mcp/_hosted/upload-page.ts, app/upload/[token]/route.ts, app/api/mcp/_hosted/link-page.ts, lib/web/download-link.ts, lib/web/page-archive.ts, app/api/mcp/_hosted/download-page.ts, app/download/[token]/route.ts, app/oauth/authorize/route.ts, app/oauth/github/callback/route.ts, app/oauth/jwks/route.ts, app/oauth/register/route.ts, app/oauth/token/route.ts

### DES-WEB-PREVIEW Preview acceptance policy

`assertPreviewUrl` accepts only an HTTPS Vercel preview host or an exact operator-allowlisted host and rejects production and localhost.
`readPreviewRunMode` requires explicit preview confirmation, exactly one mode (`smoke` or `acceptance`), and explicit generation consent
for the spending run. `hosted-preview-acceptance.ts` applies the policy before any network call, checks that `/create` redirects to `/`,
creates its story through `/api/stories`, and uploads on the `/stories/<id>` page.

- **Realizes:** ARCH-WEB-PREVIEW
- **Code:** lib/web/preview-policy.ts, scripts/hosted-preview-acceptance.ts

## Release and quality

### DES-REL-RELEASE Release scripts

`release-git.ts` asserts a clean, up-to-date `main`. `release-preflight.ts` (run first by `pnpm release:patch`, `:minor` and `:major`) asserts
that, then requires a successful run of the `quality` workflow (`quality.yml`) on main's HEAD, read with `gh run list --commit`, so main's CI
must be green before a release (BUI-2093, REQ-REL-02); a failed, pending or missing run, or an unreadable `gh` answer, stops the release with
a message that names the run. It then runs `pnpm install --frozen-lockfile`, so `node_modules` match `pnpm-lock.yaml` before anything is
bumped (BUI-2137); that install never rewrites the lockfile, and a failure stops the release. `release-open-pr.ts` first reads each
manifest's top-level version (`manifest.json` and `.claude-plugin/plugin.json`) and checks `CHANGELOG.md` for the next version through
`release-changelog.ts` (BUI-2137), so a malformed file or a missing entry stops the release with the tree untouched. It then bumps the
version in `package.json`, `manifest.json` and `.claude-plugin/plugin.json` on a `chore/release-vX.Y.Z` branch and opens a pull request.
`release-tag.ts` tags the merged `main` commit and pushes the tag, which triggers the trusted-publishing workflow.
`release-changelog.ts` holds the CHANGELOG check: the next version must have a `## <version>` entry, and the first `## ` entry must start
with a version that is not older than the next version, the same rule as the CHANGELOG test. No script holds an npm token.

- **Realizes:** ARCH-RELEASE
- **Code:** scripts/release-changelog.ts, scripts/release-git.ts, scripts/release-open-pr.ts, scripts/release-preflight.ts, scripts/release-tag.ts

### DES-QA-TRACE Traceability checker

`trace-model.ts` parses ID headings and link fields from the three documents, parses `@design` and `@verifies` tags from source and tests,
and checks: links resolve to the right level, every item is realized one level down, every file listed by a design unit carries its tag and
vice versa, every source and test file is tagged, and every item is verified at its level. It renders `TRACEABILITY.md`. `trace.ts` is the
command (`pnpm trace`, `pnpm trace:write`).

- **Realizes:** ARCH-QA
- **Code:** scripts/trace.ts, scripts/trace-model.ts
