# Wanderpage requirements

This is the top of the V-model. Everything below it — [architecture](ARCHITECTURE.md), [design](DESIGN.md), code, and tests — traces back to an
identifier in this file. [`TRACEABILITY.md`](TRACEABILITY.md) is the generated matrix and `pnpm trace` (part of `pnpm check`) fails if any link
is missing. See [`V-MODEL.md`](V-MODEL.md) for the conventions.

**Product.** Wanderpage turns a folder of travel photos into a curated, private-by-default trip page that can be hosted anywhere as plain
static files. **Version 1 is the local-first tool** (`npx @buildproven/wanderpage`). A browser-based hosted creator (SN-10 and the `REQ-WEB-*`
requirements) is built and fully tested but is deliberately **not part of v1**: running it means operating paid services for strangers
(see [`DEPLOYMENT.md`](DEPLOYMENT.md)), so the exported site and landing page do not offer it.

**Scope boundary.** Out of scope: identifying people, payments, accounts, video, RAW files, social features, and any claim about a place that
the evidence does not support.

## Stakeholder needs

A stakeholder need states what a person who owns photos wants. Acceptance tests prove each one.

### SN-01 Make a trip page from a folder

As a traveler I point the tool at a folder of photos and get a curated, good-looking trip page without editing anything by hand.

### SN-02 Never identify people, and honor my people choice

As a traveler I decide whether people may appear. The tool never names or recognizes anyone, and when I say "exclude people" it fails
rather than guesses.

### SN-03 Protect where I was

As a traveler I never leak my exact location. Place names and map points appear only when the evidence supports them and only as precisely
as I allow.

### SN-04 Keep my originals and remove hidden data

As a traveler my original files are never changed, and nothing I publish carries camera, GPS, or file-path metadata.

### SN-05 Stay in control of what is public

As a traveler nothing is public until I say so. I can review why photos were chosen, take a page down, and delete it.

### SN-06 Start in one step

As a non-technical user I can run one command (or double-click) with no account, and I can try the product with no API key and no photos.

### SN-07 Fail honestly and degrade gracefully

As a user I get a clear, actionable message when something is wrong, and an optional online source being down never breaks my page or
invents facts.

### SN-08 Host the result anywhere

As a user the output is a fast, accessible, responsive static site I can give to anyone or host on any static host.

### SN-09 Let tools and agents drive it safely

As a power user or an AI agent I can script the local workflow through a stable, machine-readable contract that cannot escape my
workspace or publish by accident.

### SN-10 Create from a browser without installing (preview)

As a visitor I can upload photos in a browser, close the tab, and return to a private draft, with short retention, explicit consent, and
an operator takedown. This is preview-gated until its acceptance run passes.

### SN-11 Trust the software supply chain

As an adopter I can install a reproducible, vulnerability-free, provenance-published package and read how every requirement is verified.

## System requirements

Each requirement is a single verifiable "shall". A requirement is verified by at least one **system** test (end-to-end, integration of the
whole pipeline, or a documented acceptance procedure).

### REQ-ING-01 Discover supported photos

The system shall recursively discover JPEG, PNG, WebP, HEIC, and HEIF files in the chosen folder and ignore all other files.

- **Needs:** SN-01

### REQ-ING-02 Preserve originals

The system shall not modify, move, or delete any original photo; all derived data shall be written to separate cache and output locations.

- **Needs:** SN-04

### REQ-ING-03 Read capture data locally

The system shall read capture time and GPS from each photo on the user's machine only, decode HEIC through a platform fallback when the
image library cannot, and skip an unreadable file with a visible message instead of aborting the run.

- **Needs:** SN-01, SN-07

### REQ-ING-04 Score technical quality

The system shall score each photo for sharpness, exposure, contrast, color, resolution, noise, and clipping, and reject frames that are
below 640×480 or nearly empty or severely exposed.

- **Needs:** SN-01

### REQ-ING-05 Detect duplicates

The system shall mark byte-identical photos as exact duplicates and group visually near-identical photos into clusters.

- **Needs:** SN-01

### REQ-SEL-01 Curate an editorial selection

The system shall select a chronologically ordered set of the strongest photos that is never larger than the input or the configured
maximum (12–60), with at most one photo per near-duplicate cluster, and shall choose a hero photo.

- **Needs:** SN-01

### REQ-SEL-02 Fail closed on people exclusion

When the user chooses to exclude people, the system shall reject every photo containing a visible person and shall fail the run, rather
than publish, if people analysis is unavailable or incomplete for any photo.

- **Needs:** SN-02

### REQ-SEL-03 Explain every decision

The system shall record a human-readable reason for every selected and every rejected photo and make it available in the local report.

- **Needs:** SN-05, SN-07

### REQ-AI-01 Require complete structured analysis

The system shall obtain exactly one validated analysis per photo from the vision model using structured outputs and shall reject an
incomplete, duplicated, or unexpected response.

- **Needs:** SN-02, SN-07

### REQ-AI-02 Retry only transient provider failures

The system shall retry rate limits and transient server errors up to three attempts and shall not retry deterministic client errors.

- **Needs:** SN-07

### REQ-AI-03 Never identify people

The system shall instruct the model never to identify a person or infer identity, relationship, or sensitive traits, and shall not ask for
or store any such attribute.

- **Needs:** SN-02

### REQ-AI-04 Work offline with a deterministic provider

The system shall provide a deterministic, offline demo that produces a complete page without an API key and without private photos.

- **Needs:** SN-06

### REQ-AI-05 Disclose the basic edit

When no API key is configured, the system shall run a clearly labeled basic edit (technical-quality curation, generic captions, no people
detection), shall say so in Studio, on the command line, and in the report, and shall refuse strict people exclusion.

- **Needs:** SN-06, SN-07, SN-02

### REQ-LOC-01 Name a place only with evidence

The system shall name a destination only when a sourced place exists within 500 m of the photo cluster, and otherwise shall omit the
specific place name and keep a generic region label.

- **Needs:** SN-03

### REQ-LOC-02 Never publish raw coordinates

The system shall publish coordinates only after rounding (approximate ≈ 11 km, precise ≈ 1 km) and shall never publish the raw GPS reading.

- **Needs:** SN-03, SN-04

### REQ-LOC-03 Honor the location privacy mode

The system shall support `hidden` (no place or route), `broad` (region labels, no coordinates), `approximate`, and `precise`, and shall
withhold location-bearing narrative and clues in `hidden` and `broad` modes.

- **Needs:** SN-03

### REQ-LOC-04 Enrich with sources and degrade gracefully

The system shall add destination context only from cited public sources and shall complete a photo-led page when an enrichment source is
unavailable.

- **Needs:** SN-03, SN-07

### REQ-PUB-01 Publish a validated manifest

The system shall describe every trip in a versioned manifest and shall refuse to publish a manifest that fails schema validation or
references a missing asset.

- **Needs:** SN-01, SN-07

### REQ-PUB-02 Publish metadata-free responsive images

The system shall publish only resized WebP derivatives (large, medium, thumbnail) with no embedded EXIF, XMP, or IPTC metadata.

- **Needs:** SN-04, SN-08

### REQ-PUB-03 Private by default, explicit publication

The system shall create every new trip as an unpublished private draft, keep its images out of the static site until published, and allow
the user to unpublish or delete it.

- **Needs:** SN-05

### REQ-PUB-04 Validate the exported artifact

The system shall scan the exact static artifact before release and fail if it contains image metadata, a local file path, a cache or
report path, or a configured secret.

- **Needs:** SN-03, SN-04

### REQ-PUB-05 Allocate readable unique page names

The system shall give each trip a readable, URL-safe page name derived from its title and shall never overwrite a different trip.

- **Needs:** SN-05, SN-08

### REQ-PUB-06 Replace the static export atomically

The system shall replace the exported site atomically and recover a complete previous export after an interruption.

- **Needs:** SN-07, SN-08

### REQ-PUB-07 Report size and decisions

The system shall write a local report of decisions and shall report the published image size against a budget.

- **Needs:** SN-05, SN-08

### REQ-PUB-08 Shareable site holds only the user's story

When a story is published, the export shall write a shareable site folder that contains the user's story and no Studio page, no demo page, and
no demo-trip images.
When no story is published, the export shall write no shareable site folder, because its home page is then the product page that links to
the demo.
When a deploy starts and that folder does not exist, the deploy shall call no deployer and shall say that no story is published and how to
publish one.
When the trip is deployed or previewed as a static site, the deploy command and the static preview shall use that folder, not the whole
export.

- **Needs:** SN-05, SN-08

### REQ-PUB-09 Name the shareable site folder

When the shareable site is ready, Studio and the README shall name that folder as the one to copy to a web host.

- **Needs:** SN-08

### REQ-PUB-10 Studio still loads from the export

When the shareable site is written, Studio shall still load from `out/` as before.

- **Needs:** SN-07, SN-08

### REQ-PRIV-1 Refuse a deploy that fails the privacy scan

When a deploy of the static site starts, the system shall run the artifact privacy scan (REQ-PUB-04) on that exact folder, with the
configured secrets from the environment unless the caller gives its own, before it calls the deployer. When the scan reports any finding,
the system shall not call the deployer and shall report every finding.

- **Needs:** SN-03, SN-04

### REQ-PRIV-2 Deploy a clean site once

When the privacy scan of the folder reports no finding, the system shall call the deployer exactly once for that folder and shall let a
deployer failure reach the caller.

- **Needs:** SN-07, SN-08

### REQ-UI-01 Studio is local only

The local Studio shall listen only on 127.0.0.1, serve only its own interface and project output, and reject requests from untrusted origins.

- **Needs:** SN-03, SN-06

### REQ-UI-02 Studio shows progress and runs one job

Studio shall show live stage progress, shall run only one trip at a time, and shall return the result, the selection, and rejected counts.

- **Needs:** SN-01, SN-05, SN-07

### REQ-UI-03 Studio reviews and publishes drafts

Studio shall list local drafts, let the user edit a draft's text, and publish, unpublish, or delete it explicitly.

- **Needs:** SN-05

### REQ-UI-04 Keep the API key private

The system shall read the API key from the shell or a private env file, shall not override a shell value with a blank placeholder, and
shall never print or store the key in output.

- **Needs:** SN-03, SN-06

### REQ-UI-05 Render an accessible responsive story

The story page shall render a complete narrative on desktop and mobile without horizontal scrolling, explain how it was made, give every
photo alternative text, and use landmark regions for assistive technology.

- **Needs:** SN-08

### REQ-UI-07 Open on the user's own story

The home page of the shareable site shall show the user's published story (or an index of their stories when there are several) and shall
show the product page only while nothing is published.

- **Needs:** SN-08, SN-01

### REQ-UI-09 Preview well when shared and show site icons

When a hosted page is shared, the page shall give Open Graph and X (Twitter) tags with a title, description, canonical URL and a large
image; the product pages shall use a 1200 × 630 JPEG card, and a published story shall use only its cover photo that the page already shows.
Every page shall name a favicon (ICO and SVG), a home-screen icon and a web manifest, and every hosted page shall end with the line
"© 2026 BuildProven. All rights reserved." and links to the terms of use and the privacy policy. The terms shall name the operating company,
disclaim warranties and limit liability.

- **Needs:** SN-08

### REQ-UI-06 Ship a permanent demo

The system shall ship a permanent `/demo` page that requires no setup.

- **Needs:** SN-06

### REQ-UI-08 Show how to use Wanderpage in Claude

The landing page shall have one "Use it in Claude" section that gives the plugin steps in this order: connect the Wanderpage plugin in
claude.ai with its server URL (`https://wanderpage.buildproven.ai/api/mcp`), ask Claude to make a trip page from the photos, open the
upload link, publish the draft, and download the ZIP. The section shall say who can sign in (invite-only unless open signup is on), and the
landing page shall not link to the retired browser creator (`/create`).

- **Needs:** SN-06, SN-09

### REQ-CLI-01 Start with one command

`npx @buildproven/wanderpage` shall set up a project folder (or reuse an existing one, refreshing its shipped files when the package version has changed without touching the user's trips or `.env.local`), install it, and open Studio, needing nothing
installed beyond Node.js and npm, show the user which of three steps it is on, and report an unsupported Node.js version in plain words with
the fix.

- **Needs:** SN-06

### REQ-INST-1 Install Node.js privately when it is missing

When no Node.js 24 or newer is on the user's computer, the one-line installer (`install.sh` for macOS and Linux, `install.ps1` for Windows)
shall download the official Node.js build into a private folder (`~/.wanderpage`), check its SHA-256 against nodejs.org's published list
before unpacking it, and start Studio with it. A suitable Node.js already present is used as is. A checksum mismatch or failed download
shall install and start nothing and say why.

- **Needs:** SN-06

### REQ-INST-2 Leave the computer's settings alone

The installer shall not change the user's PATH, shell profile, registry, or any other system setting: the private Node.js is put in front of
PATH only for the one command the installer starts.

- **Needs:** SN-06

### REQ-INST-3 Check the Windows installer's syntax in CI

Every quality workflow run shall parse `install.ps1` with the PowerShell language parser on a Linux runner, without running the script, and
shall fail that check, naming the line and column of each error, when the script does not parse.

- **Needs:** SN-06

### REQ-CLI-06 Keep the first run light

The project the launcher installs for a user shall contain only what Studio, the pipeline, and the static export need: no test, lint,
browser-automation, or hosted-service packages, and no hosted-service source in the install.

- **Needs:** SN-06

### REQ-CLI-02 Validate command-line input

The trip command shall reject a missing or invalid people mode, photo range, or privacy mode with a clear message before doing any work.

- **Needs:** SN-07

### REQ-CLI-03 Offer a stable agent contract

The local agent CLI shall expose `wanderpage/v1` commands (`inspect`, `draft:list`, `draft:show`, `draft:validate`, `draft:publish`,
`draft:unpublish`) that write exactly one JSON result with a version, operation, and change receipt, and fixed exit codes, and shall run
from an installed package in any directory without pnpm.

- **Needs:** SN-09

### REQ-CLI-04 Confine the workspace

The agent CLI shall reject path traversal, symlinked drafts, and draft identifiers outside the slug grammar, and shall touch only approved
workspace directories.

- **Needs:** SN-09, SN-04

### REQ-MCP-1 Serve the local MCP tools

When `pnpm mcp` starts, the system shall serve MCP over stdio with the tools `inspect_photos`, `create_draft`, `get_draft`,
`list_drafts`, `edit_draft`, `preview_draft`, and `publish_site`, each with a strict input schema that rejects unknown arguments.

- **Needs:** SN-09

### REQ-MCP-2 Inspect a folder through MCP

When `inspect_photos` is called with a folder path, the system shall return the photo count and whether GPS data and capture dates were
found, without writing anything.

- **Needs:** SN-09

### REQ-MCP-3 Create a private draft through MCP

When `create_draft` is called with a folder, a people setting, a location-privacy mode, an optional title, and an optional maximum photo
count, the system shall run the pipeline and return the slug and a draft summary that states the number of photos actually selected. The
selection rule (at least 18 photos, or every photo when there are fewer) is unchanged, so a smaller maximum is exceeded and the summary
says so. With people excluded and no vision provider configured, the system shall refuse with a tool error.

- **Needs:** SN-09, SN-05

### REQ-MCP-4 Read drafts through MCP

When `get_draft` is called with a slug, the system shall return the manifest and the reason each photo was selected; `list_drafts` shall
return each slug with its published state. Neither shall change a draft.

- **Needs:** SN-09, SN-04

### REQ-MCP-5 Edit a draft through MCP

When `edit_draft` is called with a slug and changes (remove a photo, set the hero, retitle, edit a caption), the system shall apply them
through the same draft check Studio uses (`normalizeDraft`), write the draft, and return the updated manifest; an invalid change shall
return a tool error and leave the draft unchanged.

- **Needs:** SN-09, SN-05

### REQ-MCP-6 Preview a draft through MCP

When `preview_draft` is called with a slug, the system shall return a contact-sheet image of the selected photos as an MCP image result,
built with `buildContactSheet` from the published WebP files (never the originals). One call shall return at most 8 sheets; when photos follow,
it shall say how many and name the next `page`, and a call with that `page` shall return them.

- **Needs:** SN-09, SN-04

### REQ-MCP-7 Publish a site through MCP

When `publish_site` is called with a slug, the system shall publish the draft, build the static site, run the privacy scan on the shareable
site `out/site/` (no Studio or demo page), and return the `out/site/` path and the scan result; when the scan finds anything, it shall return the findings as a tool error and deploy nothing.

- **Needs:** SN-09, SN-03, SN-04

### REQ-MCP-8 Report publish progress through MCP

When `publish_site` is called with a progress token, the system shall send an MCP progress notification, carrying that token, before
each build stage (static export, privacy scan, deploy); it shall send no deploy notification when the scan finds anything, and none at
all when the call carries no progress token. While the export, the deploy, or the rebuild after a failed publish runs, it shall repeat a
progress notification every 10 seconds.

- **Needs:** SN-09

### REQ-MCP-9 Reach every hosted tool through run_tool

When `run_tool` is called with no arguments, the hosted server shall list every tool it has now, except `delete_story`, with a one-line
summary and its arguments (required ones end in `*`); when it is called with a tool name and arguments, it shall check the arguments
against that tool's current schema and return the tool's own result, and it shall refuse an unknown tool, itself and `delete_story` with
a tool error that names the tools it can run. Its own input schema shall stay fixed, with `arguments` an open object, so a tool added
after a chat started is still reachable (Claude keeps a connector's tool list from the start of a chat). The server instructions shall
tell the agent to call it first and never to ask the owner to start a new chat.

- **Needs:** SN-09

### REQ-AGENT-1 Give Claude the trip workflow as a skill

The repository shall contain `skills/trip-page/SKILL.md` whose `name` matches its folder and whose `description` is at most 1,024
characters. Its body shall give the workflow (inspect a folder, create a draft, preview it, edit it, publish it) and the privacy rules:
never identify a person, keep the chosen location precision, and never publish when the scan reports findings.

- **Needs:** SN-09, SN-02, SN-03

### REQ-AGENT-2 Package the MCP server as a desktop extension

When `pnpm mcpb` runs, the system shall build a desktop extension (`.mcpb`, packed with `@anthropic-ai/mcpb`) from a `manifest.json`
that launches the stdio server from the user's Wanderpage project folder, and a skill ZIP; `mcpb validate` shall pass.

- **Needs:** SN-09, SN-06

### REQ-AGENT-3 Lead the README with the Claude install paths

The README shall start with "Use Wanderpage in Claude": install the `.mcpb` in Claude Desktop, upload the skill ZIP at Customize >
Skills, or run `claude mcp add` for Claude Code. It shall state that Studio is frozen.

- **Needs:** SN-09, SN-06

### REQ-PLUGIN-1 Validate the repository root as the Claude plugin

The repository root shall be the Wanderpage Claude plugin: `.claude-plugin/plugin.json` shall name the plugin `wanderpage` and carry the
`package.json` version, and `claude plugin validate .` shall pass at the root, without a version, icon, or root `CLAUDE.md` warning, in the
`npm test` Vitest run. The repository's agent instructions shall live in `.claude/CLAUDE.md` (with `AGENTS.md` pointing to it), not at the
plugin root. `.claude-plugin/icon.png` shall be a square PNG of 512 to 2048 px on each side, under 2 MB.

- **Needs:** SN-09, SN-06

### REQ-PLUGIN-2 Connect the plugin to the hosted MCP server

`.mcp.json` shall declare one server, `wanderpage`, of type `http` at the production `https://wanderpage.buildproven.ai/api/mcp`, with no
command, local path, header, or environment value. `.claude-plugin/plugin.json` shall have no `userConfig`, declare only that host in
`network.hosts`, link the production `/privacy` page as its privacy policy, and say that photos are uploaded through a one-time link.

- **Needs:** SN-09, SN-06, SN-03

### REQ-PLUGIN-3 Lead the README with the claude.ai plugin

The README "Use Wanderpage in Claude" section shall first give the claude.ai plugin (Customize > Plugins, then **Connect**), which works on
the web, in Claude Desktop, in the mobile apps, and in Claude Code, the connector URL `https://wanderpage.buildproven.ai/api/mcp`, and
the one-time `buildproven/wanderpage` marketplace install for Claude Code (`/plugin marketplace add buildproven/wanderpage`, then
`/plugin install wanderpage@wanderpage`). `.claude-plugin/marketplace.json` shall make the repository its own one-plugin marketplace: name
`wanderpage`, owner `BuildProven`, and one entry with the `plugin.json` name and description and source `./`. It shall then give the local Desktop extension and Claude Code server as the offline option, and say that chat on the web and in
the mobile apps cannot reach a local server.

- **Needs:** SN-09, SN-06

### REQ-CLI-05 Publish only a revalidated draft

The agent CLI shall re-run privacy validation on the draft at publish time, report the manifest and asset-tree digests of what it
published in the receipt, and never publish as a side effect of another command.

- **Needs:** SN-09, SN-05

### REQ-WEB-01 Anonymous private owner sessions

The hosted app shall give each visitor an anonymous owner session in a secure, hashed cookie and shall deny every private read to any other
session.

- **Needs:** SN-10, SN-05

### REQ-WEB-02 Explicit versioned consent

The hosted app shall refuse to create a story unless the visitor accepts the current provider and retention disclosure, and shall record
the disclosure version.

- **Needs:** SN-10, SN-03

### REQ-WEB-03 Enforce upload rules on the server

The hosted app shall enforce photo count (6–60), size (25 MiB each, 500 MiB total), and image type by byte signature on the server, using
application-owned storage paths and short-lived upload tokens.

- **Needs:** SN-10, SN-07

### REQ-WEB-04 Run durable single generation

The hosted app shall run at most one durable generation per story and per owner, shall resume a claimed run idempotently, and shall let a
failed run be retried while its sources remain.

- **Needs:** SN-10, SN-07

### REQ-WEB-05 Validate hosted output before it is a draft

The hosted app shall apply the location privacy mode and reject any output that carries raw coordinates, metadata, local paths, a secret,
or an unowned media reference.

- **Needs:** SN-10, SN-03, SN-04

### REQ-WEB-06 Publish and unpublish explicitly

The hosted app shall publish a story only on an explicit owner request for a finalized draft, shall support unpublish, and shall reject a
stale edit rather than overwrite a newer one.

- **Needs:** SN-10, SN-05

### REQ-WEB-07 Enforce retention and cleanup

The hosted app shall delete original uploads once a draft is finalized or has expired, delete abandoned drafts and expired admission
identifiers, and make deletion idempotent and retryable.

- **Needs:** SN-10, SN-04

### REQ-WEB-08 Allow operator takedown

An operator holding the separate secret shall be able to remove a public story immediately, with rate limiting and idempotent object
cleanup.

- **Needs:** SN-10, SN-05

### REQ-WEB-09 Fail closed when unconfigured or disabled

The hosted app shall return a visible configuration error, and shall not fall back to memory, local files, or mock AI in a deployed
environment, when a required service is missing or generation is disabled.

- **Needs:** SN-10, SN-07

### REQ-WEB-10 Resist abuse and cross-site requests

The hosted app shall require same-origin JSON for mutations, apply per-owner and admission-key limits without exposing the IP-derived
identifier, and send a nonce-based Content-Security-Policy.

- **Needs:** SN-10

### REQ-WEB-11 Guard preview acceptance

The hosted preview acceptance command shall run only against an operator-allowlisted preview URL, never production or localhost, and shall
require explicit consent before a spending run.

- **Needs:** SN-10, SN-11

### REQ-WEB-12 Admit only allowed signed-in subjects to the hosted tools

In every signup mode, the hosted MCP endpoint (`/api/mcp`) shall answer a request with no token or an invalid token with a 401 whose
`WWW-Authenticate` header names the protected-resource metadata, and a missing issuer or signing-key setting or an unknown
`WANDERPAGE_SIGNUP` value with a 503 that names the problem; it shall bind each admitted subject to its own private owner session, and no
hosted tool shall read or change a story that session does not own. When `WANDERPAGE_SIGNUP` is unset or `owner`, it shall admit only the
configured owner subject, answer a valid token for any other subject with a 403 before any owner session is bound, and answer a missing
`WANDERPAGE_OWNER_SUBJECT` with a 503 that names it. When `WANDERPAGE_SIGNUP` is `open`, it shall admit a valid token for any subject that
names one, without needing `WANDERPAGE_OWNER_SUBJECT`, and answer a valid token that names no subject with a 401.

- **Needs:** SN-09, SN-10, SN-05

### REQ-WEB-13 Let the owner's own Claude curate a hosted draft

When `get_photos` is called for a story that is uploading or failed, the hosted server shall return one page of small WebP previews of its
uploads, each with its photo ID, capture date and a place no finer than city level (none when the story hides location, never exact GPS),
and the cursor of the next page. When `save_curation` is called with the chosen photo IDs, captions, title and intro text, it shall store
them as the story's private draft without any AI call, and shall refuse, before it stores anything, a call without `namesNoPerson: true`,
an unknown or repeated photo ID, and, in a story that excludes people, a photo not marked as showing no person. The curation shall not
count toward any generation limit, and `start_generation` shall refuse a story with no saved curation.

- **Needs:** SN-10, SN-03, SN-04

### REQ-REL-01 Pin dependency ranges and avoid known vulnerabilities

The package shall declare no `latest` dependency range, shall ship only an allowlist of files, and shall pass a high-severity production
dependency audit.

- **Needs:** SN-11

### REQ-DEPS-4 Lock advised dependencies at or above their patched floors

For each package with an advisory that no Dependabot update could reach (fast-uri 4.x, qs 6.x, js-yaml 4.x, vite 8.x, node-forge 1.x,
postcss-selector-parser 7.x, minimatch 11.x, and ws 8.x), every version of it that `pnpm-lock.yaml` locks on the advised major line shall be at
or above the first patched release of that line.

- **Needs:** SN-11

### REQ-DEPS-5 Keep dependency overrides from admitting vulnerable versions

Every override in `pnpm-workspace.yaml` that targets an advised package (by bare name or by a `name@range` selector) shall exclude every
version below that package's patched floor, including the vulnerable versions the earlier overrides admitted (fast-uri 4.2.1, qs 6.16.0,
js-yaml 4.3.2, and minimatch 10.2.5 and 11.0.24).

- **Needs:** SN-11

### REQ-REL-02 Publish releases only from main by trusted publishing

A release shall be cut only from a clean, up-to-date `main` through a pull request and a tag, and published by the CI trusted-publishing
identity, never from a developer machine.

- **Needs:** SN-11

### REQ-REL-03 Keep one failed download from failing the security check

The quality workflow shall retry the download of the pinned gitleaks binary after a transient failure, an HTTP 5xx included, shall limit the
time of each try, and shall still check the binary's SHA-256 before it runs it.

- **Needs:** SN-11

### REQ-REL-04 Keep the complete suite inside the time limit of CI

When the quality workflow runs the complete suite, it shall run the unit tests in one job and the build, static export, privacy scan and
browser tests in another job, and the two jobs shall start at the same time. The required `summary` check shall fail when either job fails,
is cancelled or does not finish. The two jobs together shall run every command of the `test` script in `package.json`.

- **Needs:** SN-11

### REQ-QA-01 Keep the V-model traceable

The repository shall fail its quality gate when a need, requirement, architecture component, or design unit lacks an upward link, a
downward realization, or a verifying test, or when a source file or test file is untraced.

- **Needs:** SN-11

### REQ-KEELCFG-1 Let Keel run only the tests a change touches

The Keel configuration (`keel.json`) shall give a test-files command that runs each given test file with the runner that owns it: a
Playwright spec under `tests/e2e` with Playwright, after the same build `pnpm test` gives it, and any other test file with vitest. The
command shall fail when none of the given files is a test file, so it never passes without running a test.

- **Needs:** SN-11

### REQ-KEELCFG-2 Gate Keel work with the repository's own checks

The Keel configuration shall run the repository's own lint, typecheck, build, and test commands, install with the frozen lockfile, accept
only a high-severity production dependency audit that passes, keep the cross-model review on, and report to the Wanderpage Linear project.

- **Needs:** SN-11

### REQ-KEELCFG-3 Check a change against the review rules before the first gate

The repository instructions shall tell a builder to check its own diff against `REVIEW.md` before the first gate, and the repository shall
fail its tests when a page under `app/` is neither left out of the static export, replaced by a counterpart in `assets/`, nor listed as
exported unchanged, so a review finding the repository can check by itself never first appears in the gate.

- **Needs:** SN-11
