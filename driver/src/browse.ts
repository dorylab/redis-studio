import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { Cluster } from 'ioredis';
import { z } from 'zod';
import { type Client } from './client.ts';
import { invalid } from './shared.ts';
import { version, keyName } from './changes.ts';

export async function scanPage(c: Client, pattern: string, cursor = '', complete = false) {
    const nodes =
        c instanceof Cluster
            ? c.nodes('master').sort((a, b) => a.options.host!.localeCompare(b.options.host!) || a.options.port! - b.options.port!)
            : [c];
    // Require all primaries to agree on slot ownership before advancing an all-match scan.
    let topology: string[] = [];
    if (c instanceof Cluster && complete) {
        const views = await Promise.all(
            nodes.map(async n => {
                const lines = z
                    .string()
                    .parse(await n.cluster('NODES'))
                    .trim()
                    .split('\n');
                const ownership: string[] = [];
                let slots = 0;
                for (const line of lines) {
                    const [id, , flags, , , , epoch, state, ...ranges] = line.trim().split(/\s+/);
                    if (!flags.split(',').includes('master')) continue;
                    if (state !== 'connected' || /fail|noaddr|handshake/.test(flags)) throw Error('SNAPSHOT_CHANGED');
                    for (const range of ranges) {
                        if (!/^\d+(-\d+)?$/.test(range)) throw Error('SNAPSHOT_CHANGED');
                        const [start, end = start] = range.split('-').map(Number);
                        slots += end - start + 1;
                        ownership.push([range, id, epoch].join(':'));
                    }
                }
                if (slots !== 16384) throw Error('SNAPSHOT_CHANGED');
                return ownership.sort().join(',');
            }),
        );
        if (new Set(views).size !== 1) throw Error('SNAPSHOT_CHANGED');
        topology = views.slice(0, 1);
    }
    const signature = createHash('sha256')
        .update(JSON.stringify([pattern, topology, nodes.map(n => [n.options.host, n.options.port])]))
        .digest('hex');
    const [hash, i, pos] = cursor ? cursor.split(':') : [signature, '0', '0'];
    const index = Number(i);
    if (hash !== signature || !nodes[index] || !/^\d+$/.test(pos)) throw Error('SNAPSHOT_CHANGED');
    const [next, batch] = await nodes[index].scanBuffer(pos, 'MATCH', pattern, 'COUNT', 50);
    const keys = batch.filter(k => k.length > 0 && k.length <= 512 && isUtf8(k)).map(k => k.toString());
    const shard = next.toString() === '0' ? index + 1 : index;
    return { keys, skipped: batch.length - keys.length, cursor: shard < nodes.length ? [signature, shard, next.toString()].join(':') : null };
}
export const detailInput = z.strictObject({
    key: keyName,
    large: z.boolean().optional(),
    cursor: z
        .string()
        .regex(/^\d+(-\d+)?$/)
        .default('0'),
});
export async function detail(c: Client, { key, cursor, large }: z.output<typeof detailInput>) {
    const before = await version(c, key, large).catch(() => 'readonly');
    const raw = await c.type(key);
    const type = raw === 'ReJSON-RL' ? 'json' : raw;
    const ttl = await c.pttl(key);
    const expiresAt = ttl < 0 ? ttl : Number(before.split(':')[1] ?? Date.now() + ttl);
    const memory = await c.memory('USAGE', key).catch(() => null);
    const items: { field: string; value: string; score?: number }[] = [];
    let next: string | null = null;
    const pos = Number(cursor);
    if (type !== 'stream' && (!Number.isSafeInteger(pos) || pos < 0)) invalid();
    if (before === 'large' || (before === 'readonly' && type !== 'string' && (!memory || memory > 1048576)))
        return { key, type, expiresAt, memory, items, next, version: before };
    if (type === 'string') {
        const data = await c.getrangeBuffer(key, 0, 262143);
        if (data.length === 262144 || !isUtf8(data))
            return {
                preview: 'base64: ' + data.subarray(0, 256).toString('base64'),
                key,
                type,
                expiresAt,
                memory,
                items,
                next,
                version: 'readonly',
                clipped: true,
            };
        items.push({ field: '', value: data.toString() });
    } else if (type === 'json' && memory !== null && memory <= 1048576) {
        items.push({ field: '$', value: z.string().parse(await c.call('JSON.GET', key)) });
    } else if (type === 'list') {
        const values = await c.lrange(key, pos, pos + 49);
        values.forEach((value, i) => items.push({ value, field: String(pos + i) }));
        if ((await c.llen(key)) > pos + 50) next = String(pos + 50);
    } else if (type === 'stream') {
        const entries = await c.xrange(key, cursor === '0' ? '-' : '(' + cursor, '+', 'COUNT', 51);
        for (const [field, pairs] of entries.slice(0, 50)) items.push({ field, value: JSON.stringify(pairs) });
        if (entries.length > 50) next = entries[49][0];
    } else if (type === 'zset') {
        const pairs = await c.zrange(key, pos, pos + 50, 'WITHSCORES');
        for (let i = 0; i < Math.min(100, pairs.length); i += 2) items.push({ field: pairs[i], value: pairs[i], score: Number(pairs[i + 1]) });
        if (pairs.length > 100) next = String(pos + 50);
    } else if (type === 'set' || type === 'hash') {
        const [n, rows] = type === 'set' ? await c.sscan(key, cursor, 'COUNT', 50) : await c.hscan(key, cursor, 'COUNT', 50);
        if (n !== '0') next = n;
        for (let i = 0; i < rows.length; i++) {
            const field = rows[i];
            items.push(type === 'set' ? { field, value: field } : { field, value: rows[++i] });
        }
    }
    if (items.some(item => item.field.includes('�') || item.value.includes('�')) || (type === 'json' && !items.length))
        return { key, type, expiresAt, memory, items, next, version: 'readonly' };
    if (before !== 'readonly' && before !== (await version(c, key, large))) throw Error('SNAPSHOT_CHANGED');
    return { key, type, expiresAt, memory, items, next, version: before };
}
