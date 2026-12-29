import { isUtf8 } from 'node:buffer';
import type { RemoteConfig, Column } from '@getdory/app-protocol';
import { tableMetadata, tableResult, type DriverOperations } from '@getdory/app-protocol/driver';
import { Redis } from 'ioredis';
import { z } from 'zod';
import { address, invalid, safe, subset } from './shared.ts';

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
async function inspect(client: Redis, key: string) {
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
    const { host, port, tls } = address(remote);
    const db = Number(remote.database || 0);
    if (!Number.isSafeInteger(db) || db < 0) invalid();
    async function read<T>(s: AbortSignal, operation: (client: Redis) => Promise<T>) {
        return safe(s, async () => {
            const client = new Redis({
                host,
                port,
                tls,
                db,
                username: remote.username,
                password: remote.password,
                lazyConnect: true,
                enableReadyCheck: false,
                retryStrategy: () => null,
                connectTimeout: 8000,
                commandTimeout: 8000,
                maxRetriesPerRequest: 0,
            });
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
                    let cursor = '0';
                    for (let n = 0; n < 64 && keys.size < 4096; n++) {
                        s.throwIfAborted();
                        const [next, batch] = await client.scanBuffer(cursor, 'MATCH', remote.pattern || '*', 'COUNT', 100);
                        for (const key of batch) {
                            if (keys.size === 4096) break;
                            if (key.length <= 512 && isUtf8(key)) keys.add(key.toString());
                        }
                        cursor = next.toString();
                        if (cursor === '0') break;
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
        async invoke({ method, args }, s) {
            if (method === 'describeMetadata' && args.table === 'keys') return tableMetadata({ origin: 'declared', coverage: 'complete', columns });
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
