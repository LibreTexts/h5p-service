# [0.8.0](https://github.com/LibreTexts/h5p-service/compare/v0.7.0...v0.8.0) (2026-12-29)


### Features

* **visibility:** version the private set so reconcile skips mid-run pushes ([9bcde33](https://github.com/LibreTexts/h5p-service/commit/9bcde336f0f3cf7ff762cab5bf869f56afab69b6))

# [0.7.0](https://github.com/LibreTexts/h5p-service/compare/v0.6.1...v0.7.0) (2026-11-18)


### Features

* clone activities with provenance ([3951526](https://github.com/LibreTexts/h5p-service/commit/39515266bb222bafb6a5fda9507e7d574643d0a5))

## [0.6.1](https://github.com/LibreTexts/h5p-service/compare/v0.6.0...v0.6.1) (2026-11-12)


### Bug Fixes

* **embed:** patch FindTheWords sizing and drag selection in narrow frames ([7b1bba5](https://github.com/LibreTexts/h5p-service/commit/7b1bba50a87c644ffd939ce214ed09a5a855e878))

# [0.6.0](https://github.com/LibreTexts/h5p-service/compare/v0.5.1...v0.6.0) (2026-11-07)


### Features

* enable true private activities ([8cb6ab5](https://github.com/LibreTexts/h5p-service/commit/8cb6ab53999d848b5d890870a54be55139a7ee63))

## [0.5.1](https://github.com/LibreTexts/h5p-service/compare/v0.5.0...v0.5.1) (2026-11-07)


### Bug Fixes

* **storage:** bound S3 requests and stop exports and uploads from pinning socket pools ([094f497](https://github.com/LibreTexts/h5p-service/commit/094f4972835662f5a3a70b98db00912b74816302))

# [0.5.0](https://github.com/LibreTexts/h5p-service/compare/v0.4.8...v0.5.0) (2026-11-07)


### Features

* **observability:** report S3 socket pools and log downloads, uploads and slow requests ([501b28b](https://github.com/LibreTexts/h5p-service/commit/501b28bcc4c09828850c2af535b46ce07b783ec3))

## [0.4.8](https://github.com/LibreTexts/h5p-service/compare/v0.4.7...v0.4.8) (2026-11-03)


### Bug Fixes

* improve Hub cache loading and logging behavior ([ec7ee67](https://github.com/LibreTexts/h5p-service/commit/ec7ee67535d1047474fe5f1e4408b004d57a2b74))

## [0.4.7](https://github.com/LibreTexts/h5p-service/compare/v0.4.6...v0.4.7) (2026-11-01)


### Bug Fixes

* **files:** stop stalled downloads from exhausting the S3 socket pool ([46eeda7](https://github.com/LibreTexts/h5p-service/commit/46eeda7817fad8f817f173a77abefdefd8d91882))

## [0.4.6](https://github.com/LibreTexts/h5p-service/compare/v0.4.5...v0.4.6) (2026-10-28)


### Bug Fixes

* **config:** support wildcard editor parent origins ([9e2d3bd](https://github.com/LibreTexts/h5p-service/commit/9e2d3bd0f44ecb5b4a3cac346e8c894812332684))

## [0.4.5](https://github.com/LibreTexts/h5p-service/compare/v0.4.4...v0.4.5) (2026-10-27)


### Performance Improvements

* **authoring:** warm the content type cache at boot and report the editor ready sooner ([ec784fc](https://github.com/LibreTexts/h5p-service/commit/ec784fc43dbca3f35b6a5ef2d32e7ce43df99f91))

## [0.4.4](https://github.com/LibreTexts/h5p-service/compare/v0.4.3...v0.4.4) (2026-10-27)


### Bug Fixes

* return libraryTitle in save response ([bfc3df8](https://github.com/LibreTexts/h5p-service/commit/bfc3df8a17ee068773ec6198a0c0f50a15bb3c18))

## [0.4.3](https://github.com/LibreTexts/h5p-service/compare/v0.4.2...v0.4.3) (2026-10-27)


### Bug Fixes

* **authoring:** open migrated content in the editor as the player sees it ([3c98c91](https://github.com/LibreTexts/h5p-service/commit/3c98c91b7a4c96e22532dd84e8196ae2da5c40e7))

## [0.4.2](https://github.com/LibreTexts/h5p-service/compare/v0.4.1...v0.4.2) (2026-10-27)


### Bug Fixes

* **embed:** remove the #tmp suffix from file paths as Studio's validator did ([d86fbce](https://github.com/LibreTexts/h5p-service/commit/d86fbce8318128e54fb932271bd667ff8e3eb706)), closes [#tmp](https://github.com/LibreTexts/h5p-service/issues/tmp)

## [0.4.1](https://github.com/LibreTexts/h5p-service/compare/v0.4.0...v0.4.1) (2026-10-27)


### Bug Fixes

* **embed:** drop empty library slots as Studio's validator did ([c6e2f28](https://github.com/LibreTexts/h5p-service/commit/c6e2f28eb6c06f98f90ddae066e097ba94c3f1a5))

# [0.4.0](https://github.com/LibreTexts/h5p-service/compare/v0.3.0...v0.4.0) (2026-10-27)


### Bug Fixes

* **embed:** match Studio's embed page for migrated activities ([aacd3c4](https://github.com/LibreTexts/h5p-service/commit/aacd3c4860b3937f4080053431d39d451e25c435))


### Features

* **authoring:** add editor pages and capability-token access, off by default ([d7e49b6](https://github.com/LibreTexts/h5p-service/commit/d7e49b6b7d4e9ad39e8d2cfad563ec4d3cd380f2))
* **migration:** pseudonymise, verify and sweep the Studio import ([c729a71](https://github.com/LibreTexts/h5p-service/commit/c729a714231b31c9751d927028ffdfb4bda3d421))

# [0.3.0](https://github.com/LibreTexts/h5p-service/compare/v0.2.0...v0.3.0) (2026-10-24)


### Features

* **env:** support using AWS SDK default chain credentials ([93c1b70](https://github.com/LibreTexts/h5p-service/commit/93c1b70420f9758ebfd5230ff89eb7102b143610))

# [0.2.0](https://github.com/LibreTexts/h5p-service/compare/v0.1.0...v0.2.0) (2026-10-23)


### Bug Fixes

* **ci:** fail the authorization check instead of skipping the job ([f44fffa](https://github.com/LibreTexts/h5p-service/commit/f44fffaa1e20d56cdd9e4b8ba8e9134c175134a3))
* **ci:** run verification on pushes to main again ([e92f208](https://github.com/LibreTexts/h5p-service/commit/e92f208667bc9c7d0f36406d506d64335ab4c0e1))


### Features

* bump to Node 24.22.1 and harden release workflow ([11f8bb7](https://github.com/LibreTexts/h5p-service/commit/11f8bb7bc849f16284e041f59b3ca85e891a3dcc))

# Changelog

Entries below 0.2.0 were written by hand. Everything after is generated by
semantic-release from Conventional Commits on `main`.

## 0.1.0

Initial release: serving and embedding H5P activities migrated from LibreTexts
Studio. Phase 1, so authoring is not included and the editor AJAX routes are
disabled.

### Deployment notes

Every deployment-specific value is a required environment variable with no
default, and the service exits at startup naming the first one that is missing
or malformed. Set all of these before deploying:

`BASE_URL`, `MONGODB_URL`, `S3_CONTENT_BUCKET`, `S3_LIBRARY_BUCKET`,
`S3_TEMPORARY_BUCKET`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`,
`AWS_SECRET_ACCESS_KEY`, `ALLOWED_EMBED_PARENT_ORIGINS`,
`EMBED_FRAME_ANCESTORS`, `EMBED_ADAPT_REFERRERS`,
`EMBED_TRUSTED_PARENT_HOSTS`.

`AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` are required explicitly:
`@lumieducation/h5p-mongos3` does not fall back to an instance role or the AWS
SDK's default credential chain.

The attribution badge is opt-in. Without `EMBED_BADGE_HREF` no badge is
rendered, so a deployment that is not LibreTexts shows no LibreTexts branding.

See the Configuration section of README.md for the full table.
