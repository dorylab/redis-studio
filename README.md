# Redis Studio

Redis Studio 0.3.1 provides a key browser and reviewed changes for [Dory](https://github.com/dorylab/dory). It requires App API v2 and host capability 0.46.2. The signed App Center package has a separate release cycle.

## Upgrading from 0.2.0

Install a host with the [reviewed mutation protocol](https://github.com/dorylab/dory/blob/a4b889e76ca720dfae9036db764ba8aae5e56255/packages/app-protocol/README.md#reviewed-mutations-and-background-batches) before upgrading the plugin. Move custom limits from `DORY_REDIS_BATCH_LIMITS` to `DORY_PLUGIN_BATCH_LIMITS`. This setting applies to all participating plugins. Finish or stop active work before restarting the host. Previous task summaries remain in the original audit log and are not imported into the new task panel.

Redis Studio declares `approval: always`, `planChanges` and `redisVerify` in the manifest. The driver validates Redis selectors and TTL options, reads version tokens, identifies protected keys and proposes standard record changes. The host owns the frozen ID list, scope, approvals, cancellation and audit summaries. Work can request `prepareBatch` with `{"action":"expire","options":{"seconds":3600},"selector":{"pattern":"cache:*"}}` or use `ids` for an explicit list.

## Connections

Existing standalone connections keep their host, port, TLS, ACL and logical database settings. Choose Sentinel for a service name and Sentinel seeds, or Cluster for seed nodes and DB 0. Enter additional addresses as one host and port per line. Sentinel credentials and TLS are separate from data node credentials. Verify TLS certificates on untrusted networks. Cluster nodes and discovered primaries must be reachable from the Desktop host or the self-hosted Web server.

The connection pattern sets the initial scan. Use Redis ACLs to restrict access. All matches uses the scanned pattern and current type filter. Explicit selections use the checked keys. Neither filter restricts access to the connection. Native Explorer retains its bounded preview of up to 4,096 UTF-8 keys. Use the custom browser for incremental SCAN, exact key lookup and member pages.

## Changing data

Use Redis 7 or newer for writes. In addition to the relevant data commands, the guard needs EVAL, TYPE, MEMORY USAGE, DUMP and PEXPIRETIME. Read-only accounts can still use Explorer. Dory requires Work read and write permissions, SQL read and write permissions and access to this connection. An existing Work plugin allowlist also applies. Work proposals require explicit approval even in full mode.

- Create or edit strings, hash fields, list positions, sets and sorted sets. Select an existing row before editing it. Updates keep the expiration by default.
- Append a Stream entry as a JSON object with string values. Remove entries by ID. Removal can affect consumer groups.
- RedisJSON requires the module and COMMAND INFO for discovery. Use $ for a document and simple paths such as $.address.city or $.items[0] for nodes. Delete the whole key separately. A string containing JSON remains a string.
- Each update or deletion compares serialized contents and absolute expiry inside Redis. A stale preview cannot overwrite a newer value. Verify uncertain outcomes by refreshing before another attempt. No automatic replay occurs.

## Batch tasks

Select keys across pages or scan all matches of the displayed glob. The local Desktop host or Web server completes and deduplicates the scan before approval. SCAN does not provide a point-in-time snapshot. Unsupported keys, incomplete topology or a scan exceeding 100,000 keys block an all-match preview. Keys must be nonempty UTF-8 and at most 512 bytes.

For type-filtered tasks, Work can pass `options.type` alongside the selector, for example `{"action":"delete","selector":{"pattern":"cache:*"},"options":{"type":"hash"}}`. The driver checks the type when capturing each version and when preparing a retry. The browser refreshes the key list and open details after each batch, including a stopped or failed task.

Approve each batch separately for deletion, expiration in seconds or removal of TTL. Administrators can set DORY_PLUGIN_BATCH_LIMITS to a JSON object mapping organization IDs to limits with a wildcard fallback. The default is 1,000 keys. The 1 MiB automatic guard skips large keys. Individual review allows a bounded recheck up to 8 MiB. Truncated and binary string previews stay read-only.

Leaving the page does not stop a scan or approved batch. Stop prevents further submissions and preserves completed work. Reopen the batch panel on the same host process to see results. The host retains recent previews in memory for an hour when idle and writes summary checkpoints to Dory audit history without raw values. Restart interrupts active jobs. Use one server process or sticky routing. Re-preview skipped, failed or remaining entries separately. Check unknown outcomes individually.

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

## Integration checks

Run npm run test:e2e after installing Playwright Chromium to exercise both SDK handshakes in four locales using a simulated host. For live tests use a disposable local Redis. Set REDIS_TEST_PORT and optionally REDIS_JSON=1. For the topology tests run node --test tests/crud.test.ts with TEST_MODE=Cluster or TEST_MODE=Sentinel and Sentinel service name mymaster. The tests write generated keys.

## Protocol dependencies

The protocol and SDK archives in vendor come from [Dory commit a4b889e7](https://github.com/dorylab/dory/tree/a4b889e76ca720dfae9036db764ba8aae5e56255/packages). Both packages retain the App Kit 1.2.0 version. Run npm pack in packages/app-protocol and packages/app-sdk after installing the Yarn workspace dependencies to reproduce them. The lockfile records archive integrity.
