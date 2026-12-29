# Redis Studio

Read-only data source for [Dory](https://github.com/dorylab/dory). Requires a host with API v2 and capability level 0.46.0 or newer. This source checkout is independent of the signed App Center catalog.

## Connect

Enter the standalone Redis host, port, ACL credentials and optional numeric database (default 0). The optional key pattern filters the Explorer preview. It is not an access policy. Restrict key access with the Redis account. Sentinel and Cluster discovery are outside this release. Use Verify for TLS with server identity checks. Disabled sends traffic in plaintext and is intended for isolated test networks.

Use a restricted account. Desktop connects from the Mac. A self-hosted Web installation connects from its Linux server. Save credentials in the Dory connection form only.

Browse the keys table for type, remaining lifetime in seconds, size and a string preview of up to 256 bytes. A TTL of -1 means persistent and -2 means absent. Non-string values show size where available. Preview scans are partial, bounded to 64 SCAN calls and 4,096 UTF-8 keys of at most 512 bytes. Refresh the first page to rebuild the index.

In Work, use inspectKeys with 1–20 distinct exact keys to make a chart or report over that set. Values can change between reads. Set REDIS_TEST_PORT to the port of a disposable local Redis to include the live test.

## Build and test

Use Node.js 24 and npm on macOS arm64, Linux x64 or Linux arm64.

```sh
npm ci
npm ci --prefix driver --ignore-scripts
npm test
npm run check
npm run build
npm run package:local
```

Install the local archive from `dist/local` through App Center to test a real service. The local ID is distinct from the release ID. Verify the connection, schema, cancelled requests, sample results, and access after revocation before publishing. Automated checks alone do not establish compatibility with a live deployment.

`npm run package` builds an unsigned review archive under `dist`. Pushes run verification and packaging only. Publishing requires an explicit workflow dispatch and [App Center review](https://github.com/dorylab/dory-apps#publish-a-data-source).

## Protocol dependency

The [protocol source](https://github.com/dorylab/dory/tree/eed8d4a1b70d93b422e7148f814a289073babb91/packages/app-protocol) is pinned as `vendor/protocol.tgz` for the host features used here. Its source package retains the App Kit 1.2.0 version. To reproduce it, check out that commit of Dory, install the Yarn workspace dependencies and run `npm pack` inside `packages/app-protocol`. The lockfile records the archive integrity.
