# LibreTexts H5P Service

Hosts and plays H5P interactive activities for LibreTexts. This is the
replacement for the H5P engine inside LibreTexts Studio, which ran on an
end-of-life Drupal 9.4 / PHP 7.4 stack.

The service owns H5P primitives only: libraries, content, content files, the
player and the embed page. Everything around an activity — its title, author,
collaborators, subjects, tags, collections and catalog listing — lives in
Conductor, which addresses activities here by their H5P content id.

## Why this is a separate repository

It is built on [`@lumieducation/h5p-server`](https://github.com/Lumieducation/H5P-Nodejs-library),
which is GPL-3.0-or-later. Conductor is MIT. Keeping the H5P engine in its own
codebase and talking to it over HTTP preserves both licenses, and it lets the
player be cached and scaled separately from the application.

## Public contracts

Three things here are depended on by software outside LibreTexts' control.
Changing any of them breaks published textbooks or student grading.

**1. Embed URL.** Activities are embedded across the LibreTexts libraries as:

```html
<iframe src="https://studio.libretexts.org/h5p/{id}/embed" width=":w" height=":h"
        frameborder="0" allowfullscreen="allowfullscreen"></iframe>
<script src="https://studio.libretexts.org/modules/custom/h5p/vendor/h5p/h5p-core/js/h5p-resizer.js"
        charset="UTF-8"></script>
```

The `{id}` is the integer Studio assigned. The Drupal-shaped resizer path is
served as a permanent redirect to `/h5p/core/js/h5p-resizer.js`, and so is its
`/modules/contrib/...` variant, which ADAPT loads.

**2. The embed messaging protocol** (`public/embed.js`). The embed posts
`loaded` to its parent on load, relays every xAPI statement, and accepts
`{elements}` and `{templates}` messages that let the parent restyle the
activity. ADAPT grades against the xAPI relay and restyles through the inbound
messages. Treat that file as an interface document.

**3. Content ids.** The migration carries Studio's `h5p_content.id` values
across unchanged via `addContent(..., contentId)`. ADAPT's question bank and
every published embed address activities by that integer.

One deliberate change from Studio: inbound style messages are now checked
against `ALLOWED_EMBED_PARENT_ORIGINS`. Studio accepted them from any origin,
which let any page framing an activity rewrite its DOM.

## H5P version pinning

| Component | Version | Source |
| --- | --- | --- |
| `@lumieducation/h5p-server` | 10.0.4 | targets H5P core API 1.27 |
| H5P core client library | 1.27.0 | `h5p/h5p-php-library` |
| H5P editor client library | 1.25 | `h5p/h5p-editor-php-library` |

These match what Studio ran (`h5p/h5p-core` 1.27.0, `h5p/h5p-editor` 1.25),
which is what lets existing content types load without modification. Do not bump
them without re-testing against real activities.

The client libraries are fetched rather than vendored, by
`scripts/fetch-h5p-core.mjs` on postinstall. They are the MIT browser runtime,
not the GPL server code.

## Getting started

```bash
npm install            # also fetches and checksums the H5P client libraries
cp .env.example .env   # fill in the required section
npm run dev
```

## Configuration

Variables in the first table are required and have no default. The service
exits at startup and logs the first one that is missing or malformed.

Deployment-specific values are required on purpose as this repository is public,
so a default would be inherited silently by a fork.

| Variable | Purpose |
| --- | --- |
| `BASE_URL` | Public origin this service answers on, as a bare origin. The embed document emits same-origin relative URLs, so a wrong value does not break embeds loading. It does appear in the code the H5P Embed button offers readers for pasting elsewhere, so production must be `https://studio.libretexts.org`. |
| `MONGODB_URL` | MongoDB holding content parameters, metadata and library records. |
| `S3_CONTENT_BUCKET` | Bucket for content files. |
| `S3_LIBRARY_BUCKET` | Bucket for library files. |
| `S3_TEMPORARY_BUCKET` | Bucket for uploads. |
| `AWS_REGION` | Region for the three buckets. |
| `ALLOWED_EMBED_PARENT_ORIGINS` | Comma-separated bare origins allowed to drive the embed's styling API. A trust boundary: an origin here can rewrite the embed's DOM. |
| `EMBED_FRAME_ANCESTORS` | Space-separated CSP source list for the embed route's `frame-ancestors`. Validated and rebuilt before it reaches the header. |
| `EMBED_ADAPT_REFERRERS` | Comma-separated bare origins where the embed hides its export, embed and H5P links because the host supplies its own controls. |
| `EMBED_TRUSTED_PARENT_HOSTS` | Comma-separated bare host names treated as first-party. Everyone else sees the attribution badge. Matched exactly or by dot-suffix. |

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5100` | Listen port. Matches the Dockerfile's `EXPOSE` and healthcheck. |
| `NODE_ENV` | `development` | One of `development`, `test`, `production`. |
| `LOG_LEVEL` | `info` in production, else `debug` | A pino level. |
| `S3_STREAM_IDLE_TIMEOUT_MS` | `30000` | How long a file download may make no progress before it is closed, which frees its S3 socket. |
| `S3_POOL_REPORT_INTERVAL_MS` | `60000` | How often the `s3-pool` log line reports sockets in use and queued per S3 client and bucket, with requests in flight. A warning whenever a request queued. |
| `SLOW_REQUEST_LOG_MS` | `10000` | Requests at least this long are logged as warnings. Downloads and uploads are logged always, and any request whose client left early. |
| `S3_REQUEST_TIMEOUT_MS` | `30000` | How long an S3 request may wait for its response headers, time queued for a socket included, before it fails. Response bodies are not covered. |
| `S3_POOL_UNHEALTHY_AFTER_MS` | `120000` | How long any S3 pool may stay full with requests queued before `/health` returns 503, so the task is replaced. |
| `DOWNLOAD_MAX_CONCURRENT` | `4` | `.h5p` downloads running at once. Further requests get a 503 with `Retry-After: 60`. |
| `MONGODB_DB` | `h5p` | Database name. |
| `MONGODB_CONTENT_COLLECTION` | `h5p_content` | Content records. |
| `MONGODB_LIBRARY_COLLECTION` | `h5p_libraries` | Library records. |
| `MONGODB_COUNTER_COLLECTION` | `h5p_counters` | Content-id sequence, kept apart so allocating an id never contends with a content write. |
| `AWS_S3_ENDPOINT` | unset | Set for S3-compatible storage such as MinIO. Unset, the region resolves the real endpoint. |
| `AWS_ACCESS_KEY_ID` | unset | Static S3 credentials. Unset, the AWS SDK resolves credentials through its default provider chain, so a deployment on ECS, EKS or EC2 uses its task role or instance profile and needs no IAM user. Set both or neither: half a pair is rejected at startup, because the chain would otherwise fall through to a different identity. |
| `AWS_SECRET_ACCESS_KEY` | unset | As above. Local MinIO development is the main reason to set the pair. |
| `H5P_CORE_PATH` | `h5p/core` | On-disk H5P core client library. Coupled to the image layout. |
| `H5P_EDITOR_PATH` | `h5p/editor` | On-disk H5P editor client library. |
| `EMBED_BADGE_HREF` | unset | Attribution badge link. With no href the badge is not rendered, so a deployment that is not LibreTexts shows no LibreTexts branding. |
| `EMBED_BADGE_LOGO_URL` | unset | Badge logo. |
| `EMBED_BADGE_LABEL` | unset | Badge text and link title. |
| `AUTHORING_ENABLED` | `false` | `true` accepts Conductor-signed capability tokens for H5P authoring. Off, every request is anonymous and an Authorization header is ignored. Keep it off in production until Studio authoring is frozen and the id counter re-seeded. |
| `EDITOR_PARENT_ORIGINS` | unset | Required when `AUTHORING_ENABLED=true`. Conductor's origins, comma-separated: the only pages that may frame the editor (`frame-ancestors`) and exchange messages with it. An entry may be a `https://*.host` pattern for campus instances. Narrower than `EMBED_FRAME_ANCESTORS` on purpose. |
| `CAPABILITY_TOKEN_PUBLIC_KEYS` | unset | Required when `AUTHORING_ENABLED=true`. Conductor's Ed25519 public keys as a JWK set, each with a `kid`: `{"keys":[{"kty":"OKP","crv":"Ed25519","x":"...","kid":"..."}]}`. Not secret. A key carrying `d` (a private key) is refused at startup. List two keys while rotating. |
| `PRIVATE_CONTENT_ENFORCED` | same as `AUTHORING_ENABLED` | `true` refuses the embed, parameters and `.h5p` download of content Conductor has marked private, unless the request carries a `view` or `edit` token for that id (the embed takes it as `?token=`). A refusal is the same 404 as a missing id. Content files stay public. Needs `AUTHORING_ENABLED=true`, and setting it `true` without authoring stops startup. `false` still stores private flags, so they can be populated and checked before anything is refused. |

`STUDIO_MYSQL_*` are read only by the migration, lazily, so the service never
demands them. See `.env.example`.

## Docker

The image is published to GitHub Container Registry by a manually triggered
workflow, never automatically on merge or release.

```bash
docker pull ghcr.io/libretexts/h5p-service:<version>

docker run --rm -p 5100:5100 --env-file .env ghcr.io/libretexts/h5p-service:<version>
```

It listens on `$PORT` (5100), answers `GET /health`, runs as uid 1000 (`node`),
and serves a `HEALTHCHECK` that polls `/health`. The H5P client libraries are
fetched and checksum-verified during the build, not at runtime. The migration
is excluded from the compiled output, so it cannot be run from the image.

To build locally:

```bash
docker build --build-arg VERSION=0.0.0-dev --build-arg REVISION=$(git rev-parse HEAD) -t h5p-service:local .
```

## Releasing

Both release and image publish are manually triggered.

To cut a release, run the **Release New Version** workflow. semantic-release
reads the [Conventional Commits](https://www.conventionalcommits.org) landed
since the last tag to decide the next version, then writes a git tag, a GitHub
release and `CHANGELOG.md`. Nothing is published to npm. Only accounts listed
in the `DEPLOYMENT_AUTHORIZED_USERS` secret can run it.

The commit messages still decide the version, so they matter even though the
trigger is manual. See CONTRIBUTING.md, including why `BREAKING CHANGE:` must
not be used before 1.0.

Publishing an image is a separate step after the release: run the **Docker**
workflow, give it the tag to build, and tick `push_latest` only when that build
should become `:latest`. It is gated by the same authorized-users secret.

## Scripts

| Script | What it does |
| --- | --- |
| `npm run dev` | Watch mode with `.env` loaded |
| `npm run build` | Compile TypeScript to `dist/`, excluding the migration |
| `npm start` | Run the compiled service |
| `npm run typecheck` | Types only, no emit, including the migration |
| `npm run fetch:h5p-core` | Re-fetch and verify the H5P client libraries |
| `npm run verify:embed-contract` | Assert the public contracts above still hold |
| `npm run verify:capability-token` | Assert token verification and the permission system Lumi is given |
| `npm run verify:file-streaming` | Assert the file and download routes keep their responses and never leave an S3 socket pool pinned, and that S3 requests time out |
| `npm run verify:content-storage` | Exercise content storage against a real MongoDB and MinIO |
| `npm run verify:authoring` | Exercise the authoring routes against a real MongoDB and MinIO, with authoring on |
| `npm run migrate:studio-content` | One-time import of Studio libraries and content |
| `npm run verify:studio-import` | Check an import against Studio: records, files, and optionally live embeds |
| `npm run verify:embed-sweep` | Load sampled embeds in Chromium inside a cross-origin parent and report errors, rendering and resizer failures by content type. Needs `--base-url=`; one-time `npx playwright-core install chromium-headless-shell` |

`verify:embed-contract` needs no database and runs in CI on every pull request.
`verify:content-storage` needs local containers and is a manual gate; run it
before any change under `src/storage/`.

## Migrating from Studio

`npm run migrate:studio-content` imports libraries and content from a Studio
MySQL database, preserving content ids. It is a dry run unless given
`--commit`, and it is idempotent: records are upserted by their natural key, so
a re-run after a partial failure resumes rather than duplicating.

It pseudonymises by default. Author names become stable fake names, email
addresses are redacted from metadata and activity text, and author comments are
dropped. That needs `STUDIO_PSEUDONYM_SALT`, a secret injected with `asm-exec`.
Pass `--with-identities` to import real identifying information. Only the
production import should do that.

It needs the `STUDIO_MYSQL_*` variables and the content files synced into
`S3_CONTENT_BUCKET` first. See the header of
`src/migrations/importStudioContent.ts`. The migration is not part of the
Docker image; run it from a checkout.

`npm run verify:studio-import` checks the result afterwards and changes
nothing. It compares content ids and libraries between Studio and Mongo, checks
the id counter, and confirms library files and a sample of content files exist
in S3. With `--base-url=` it also requests sampled embeds and both legacy
resizer paths. It exits non-zero on anything unexplained. Options are in the
header of `src/migrations/verifyStudioImport.ts`.

## Status

Phase 1: serving and embedding activities migrated from Studio.

Authoring is built and switched off by default (`AUTHORING_ENABLED`). Turned
on, the service adds:

| Route | Needs | Purpose |
| --- | --- | --- |
| `GET /h5p/new/edit`, `GET /h5p/{id}/edit` | nothing; the page waits for a token | The editor page Conductor frames. Speaks the protocol in `public/editor-page.js`. |
| `POST /h5p/{id}/save` | `edit` token for `{id}` | Saves the editor's content and the author's display options. |
| `POST /h5p/service/allocate` | `allocate` token | Takes the next content id for a new activity. Server to server. |
| `DELETE /h5p/service/content/{id}` | `delete` token for `{id}` | Deletes content and its files. Server to server. |
| `PUT /h5p/service/content/{id}/visibility` | `visibility` token for `{id}` | Body `{"private": true\|false}`. Marks content private or public. Server to server. |
| `GET /h5p/service/private-content` | `visibility` token with no `cid` | Returns `{version}`, the visibility version. Conductor's reconcile job reads it before listing its private activities. |
| `PUT /h5p/service/private-content` | `visibility` token with no `cid` | Body `{"contentIds": [...], "version": n}`. Makes that list the complete private set, skipping content pushed or cloned after `version`, and returns `{marked, cleared, unknown}`. Conductor's reconcile job. |
| `/h5p/ajax`, `/h5p/editor/*`, `/h5p/temp-files/*` | a token for `/h5p/ajax` | H5P's own editor routes, from Lumi. |

Tokens are Ed25519 JWTs signed by Conductor. This service verifies them and never issues them. The design is in `H5P_AUTHORING_DESIGN.md` in the migration workspace.
