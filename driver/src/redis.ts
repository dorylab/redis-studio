import { verify } from './verify.ts';
import { isUtf8 } from 'node:buffer';
import type { RemoteConfig, Column } from '@getdory/app-protocol';
import { tableMetadata, tableResult, type DriverOperations } from '@getdory/app-protocol/driver';
import { clientFor, type Client } from './client.ts';
import { version, change, keyName } from './changes.ts';
import { scanPage, detail, detailInput } from './browse.ts';
import { z } from 'zod';
import { invalid, safe, subset } from './shared.ts';

const columns: Column[] = [
    { name: 'key', type: 'TEXT' },
    { name: 'type', type: 'TEXT' },
    { name: 'ttlSeconds', type: 'INTEGER' },
    { name: 'size', type: 'INTEGER', nullable: true },
    { name: 'preview', type: 'TEXT', nullable: true },
    { name: 'clipped', type: 'BOOLEAN' },
];
const keysRequest = z.strictObject({
    keys: z
        .array(z.string().min(1).max(512))
        .min(1)
        .max(20)
        .refine(keys => new Set(keys).size === keys.length),
});
async function inspect(client: Client, key: string) {
    const [type, ttlSeconds] = await Promise.all([client.type(key), client.ttl(key)]);
    let preview: string | null = null;
    let size: number | null = null;
    if (type === 'string') {
        size = await client.strlen(key);
        const data = await client.getrangeBuffer(key, 0, 255);
        preview = isUtf8(data) ? data.toString() : 'base64:' + data.toString('base64');
    } else if (type === 'list') size = await client.llen(key);
    else if (type === 'hash') size = await client.hlen(key);
    else if (type === 'set') size = await client.scard(key);
    else if (type === 'zset') size = await client.zcard(key);
    else if (type === 'stream') size = await client.xlen(key);
    return { key, type, ttlSeconds, size, preview, clipped: type === 'string' && size !== null && size > 256 };
}

export async function connect({ remote }: RemoteConfig, signal: AbortSignal): Promise<DriverOperations> {
    async function read<T>(s: AbortSignal, operation: (client: Client) => Promise<T>) {
        return safe(s, async () => {
            const client = clientFor(remote);
            // ioredis otherwise prints raw connection failures to the process log.
            client.on('error', () => {});
            const abort = () => client.disconnect();
            s.addEventListener('abort', abort, { once: true });
            try {
                await client.connect();
                s.throwIfAborted();
                return await operation(client);
            } finally {
                s.removeEventListener('abort', abort);
                client.disconnect();
            }
        });
    }
    await read(signal, client => client.ping());
    // Keep a bounded key index for this Explorer session only. Work can start
    // a fresh session for every read, so scans never establish completeness.
    let index: string[] | undefined;
    return {
        listTables: () => ['keys'],
        describeTable: ({ table }) => (table === 'keys' ? columns : invalid()),
        scan({ table, offset, limit, columns: requested }, s) {
            if (table !== 'keys') invalid();
            const fields = subset(
                columns.map(c => c.name),
                requested,
            );
            return read(s, async client => {
                if (!index || offset === 0) {
                    const keys = new Set<string>();
                    let cursor = '';
                    for (let n = 0; n < 64 && keys.size < 4096; n++) {
                        s.throwIfAborted();
                        const batch = await scanPage(client, remote.pattern || '*', cursor);
                        for (const key of batch.keys) if (keys.size < 4096) keys.add(key);
                        if (!batch.cursor) break;
                        cursor = batch.cursor;
                    }
                    index = Array.from(keys).sort();
                }
                const page = index.slice(offset, offset + limit);
                const values = await Promise.all(page.map(key => inspect(client, key)));
                const rows = values.map(row => Object.fromEntries(Object.entries(row).filter(([field]) => fields.includes(field))));
                const nextOffset = offset + rows.length;
                return { rows, nextOffset, hasMore: nextOffset < index.length, partial: true };
            });
        },
        async query({ table, id, filter }, s) {
            if (table !== 'keys' || filter) invalid();
            const key = keyName.parse(id);
            return read(s, async c => {
                const d = await detail(c, { key, cursor: '0' });
                const values = {
                    type: d.type,
                    expiresAt: d.expiresAt,
                    ...(d.type === 'string' && d.items.length ? { value: d.items[0].value } : {}),
                };
                return { rows: d.type === 'none' ? [] : [{ id: key, version: d.version, values }], hasMore: false };
            });
        },
        insert({ table, id, values }, s) {
            if (table !== 'keys') invalid();
            return read(s, c => change(c, keyName.parse(id), 'missing', values, 'insert'));
        },
        update({ table, id, values, version: v }, s) {
            if (table !== 'keys') invalid();
            return read(s, c => change(c, keyName.parse(id), z.string().parse(v), values, 'update'));
        },
        delete({ table, id, version: v }, s) {
            if (table !== 'keys') invalid();
            return read(s, c => change(c, keyName.parse(id), z.string().parse(v), {}, 'delete'));
        },
        async invoke({ method, args }, s) {
            if (method === 'describeMetadata' && args.table === 'keys') return tableMetadata({ origin: 'declared', coverage: 'complete', columns });
            if (method === 'redisPage')
                return read(s, async c => {
                    const pattern = z
                        .string()
                        .max(1024)
                        .parse(args.pattern ?? remote.pattern ?? '*');
                    const batch = await scanPage(
                        c,
                        pattern,
                        z
                            .string()
                            .max(128)
                            .parse(args.cursor ?? ''),
                        args.complete === true,
                    );
                    if (!args.metadata) return batch;
                    const rows = await Promise.all(
                        batch.keys.map(async key => {
                            const raw = await c.type(key);
                            return { key, type: raw === 'ReJSON-RL' ? 'json' : raw, ttlSeconds: await c.ttl(key) };
                        }),
                    );
                    const json = await c
                        .call('COMMAND', 'INFO', 'JSON.GET')
                        .then(r => Array.isArray(r) && !!r[0])
                        .catch(() => false);
                    return { ...batch, pattern, db: Number(remote.database || 0), rows, json };
                });
            if (method === 'redisVerify') return read(s, c => verify(c, args));
            if (method === 'redisValue') return read(s, c => detail(c, detailInput.parse(args)));
            if (method === 'redisVersions')
                return read(s, async c => ({
                    versions: await Promise.all(keysRequest.parse(args).keys.map(k => version(c, keyName.parse(k)).catch(() => 'error'))),
                }));
            const input = keysRequest.safeParse(args);
            if (method !== 'inspectKeys' || !input.success) invalid();
            const rows = await read(s, client => Promise.all(input.data.keys.map(key => inspect(client, key))));
            return tableResult({ columns, rows, scope: 'complete', replayable: true });
        },
        close() {
            index = undefined;
        },
    };
}
