import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { open } from '../driver/src/index.ts';

test('guarded creation, member edits, expiry conflicts and deletion', { skip: !process.env.REDIS_TEST_PORT }, async () => {
    const session = await open({
        remote: {
            host: '127.0.0.1',
            port: process.env.REDIS_TEST_PORT!,
            tls: 'Disabled',
            mode: process.env.TEST_MODE ?? 'Standalone',
            master: 'mymaster',
        },
    });
    try {
        for (const type of ['string', 'hash', 'set', 'zset', 'list', 'stream', ...(process.env.REDIS_JSON ? ['json'] : [])]) {
            const id = 'dory-test:' + randomUUID(),
                table = 'keys';
            const read = async () =>
                (await session.invoke({ method: 'redisValue', args: { key: id } })) as {
                    type: string;
                    version: string;
                    items: { field: string; value: string }[];
                    expiresAt: number;
                };
            const values = {
                type,
                value: type === 'json' || type === 'stream' ? '{"a":"b"}' : 'abc',
                ...(type === 'json' ? { field: '$' } : type === 'hash' ? { field: 'h' } : type === 'zset' ? { score: 1 } : {}),
            };
            await session.insert({ table, id, values });
            await assert.rejects(session.insert({ table, id, values }));
            const original = await read();
            let cursor = '',
                seen = false;
            do {
                const page = (await session.invoke({ method: 'redisPage', args: { pattern: id, complete: true, cursor } })) as {
                    keys: string[];
                    cursor: string | null;
                };
                if (page.keys.includes(id)) seen = true;
                cursor = page.cursor ?? '';
            } while (cursor);
            assert.ok(seen);
            assert.equal(original.type, type);
            const expiresAt = Date.now() + 120000;
            await session.update({ table, id, version: original.version, values: { op: 'expiry', expiresAt } });
            await assert.rejects(session.delete({ table, id, version: original.version }));
            const current = await read();
            assert.equal(current.expiresAt, expiresAt);
            await session.update({
                table,
                id,
                version: current.version,
                values:
                    type === 'stream'
                        ? { op: 'append', value: '{"new":"event"}' }
                        : { field: type === 'json' ? '$.a' : current.items[0].field, value: type === 'json' ? '"new"' : 'new', score: 2 },
            });
            const after = await read();
            assert.equal(after.expiresAt, expiresAt);
            assert.ok(after.items.some(item => item.value.includes('new')));
            if (type !== 'string')
                await session.update({
                    table,
                    id,
                    version: after.version,
                    values: { op: 'remove', field: type === 'json' ? '$.a' : after.items[0].field },
                });
            const last = await read();
            if (last.type !== 'none') await session.delete({ table, id, version: last.version });
            assert.equal((await read()).type, 'none');
        }
    } finally {
        await session.close();
    }
});
test('list positions, duplicates and same-length edits are guarded', { skip: !process.env.REDIS_TEST_PORT }, async () => {
    const client = await open({
        remote: {
            host: '127.0.0.1',
            port: process.env.REDIS_TEST_PORT!,
            tls: 'Disabled',
            mode: process.env.TEST_MODE ?? 'Standalone',
            master: 'mymaster',
        },
    });
    const id = 'dory-list:' + randomUUID(),
        table = 'keys';
    const read = async () => (await client.invoke({ method: 'redisValue', args: { key: id } })) as { version: string; items: { value: string }[] };
    try {
        await client.insert({ table, id, values: { type: 'list', value: 'aa' } });
        const old = (await read()).version;
        await client.update({ table, id, version: old, values: { op: 'set', field: '0', value: 'bb' } });
        await assert.rejects(client.delete({ table, id, version: old }));
        for (const values of Array.of<Record<string, string>>(
            { op: 'append', value: 'bb' },
            { op: 'before', field: '1', value: 'x' },
            { op: 'remove', field: '0' },
        )) {
            await client.update({ table, id, version: (await read()).version, values });
        }
        assert.deepEqual(
            (await read()).items.map(i => i.value),
            ['x', 'bb'],
        );
        await client.delete({ table, id, version: (await read()).version });
    } finally {
        await client.close();
    }
});
