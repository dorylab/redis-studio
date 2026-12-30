import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { batchPage, manifestSchema } from '@getdory/app-protocol';
import manifest from '../dory.manifest.json' with { type: 'json' };
import { open } from '../driver/src/index.ts';

test('batch preparation and verification are private, explicitly declared hooks', () => {
    const app = manifestSchema.parse(manifest);
    assert.equal(app.type, 'datasource');
    const policy = app.driver.mutations!;
    assert.equal(policy.approval, 'always');
    for (const hook of [policy.batch!.planner, policy.verify!]) {
        assert.ok(app.driver.methods.includes(hook));
        assert.ok(!app.driver.reads?.some(r => r.method === hook));
    }
});

test('batch preview validates the selection, never writes and preserves expiration semantics', { skip: !process.env.REDIS_TEST_PORT }, async () => {
    const client = await open({
        remote: {
            host: '127.0.0.1',
            port: process.env.REDIS_TEST_PORT!,
            tls: 'Disabled',
            mode: process.env.TEST_MODE ?? 'Standalone',
            master: 'mymaster',
        },
    });
    const prefix = 'dory-batch-' + randomUUID();
    const id = prefix + '-1',
        table = 'keys';
    const request = async (plan: object, cursor?: string) =>
        batchPage.parse(await client.invoke({ method: 'planChanges', args: { plan, ...(cursor && { cursor }) } }));
    const selector = { pattern: prefix + '*' };
    const read = async () => (await client.query({ table, id, limit: 1 })).rows[0];
    try {
        await client.insert({ table, id, values: { type: 'string', value: 'hello' } });
        const prior = await read();
        for (const plan of [
            { action: 'delete', ids: [id], selector },
            { action: 'expire', ids: [id] },
            { action: 'persist', ids: [id], options: { seconds: 1 } },
            { action: 'other', selector },
        ]) {
            await assert.rejects(request(plan), /INVALID_REQUEST/);
        }
        const preview = await request({ action: 'expire', options: { seconds: 60 }, ids: [id, prefix + '-absent'] });
        assert.deepEqual(preview.items, [
            { id, version: prior.version },
            { id: prefix + '-absent', warning: 'missing' },
        ]);
        assert.deepEqual(preview.mutation, { table, method: 'update', values: { op: 'expiry' }, timeOffsetsMs: { expiresAt: 60000 } });
        const persist = await request({ action: 'persist', ids: [id] });
        assert.deepEqual(persist.mutation, { table, method: 'update', values: { op: 'expiry', expiresAt: -1 } });
        let cursor: string | undefined;
        const found = new Set<string>();
        do {
            const page = await request({ action: 'delete', selector }, cursor);
            assert.deepEqual(page.mutation, { table, method: 'delete' });
            for (const item of page.items) found.add(item.id);
            cursor = page.cursor ?? undefined;
        } while (cursor);
        assert.deepEqual([...found], [id]);
        assert.deepEqual(await read(), prior);
        await client.update({ table, id, version: prior.version!, values: { value: 'world' } });
        await assert.rejects(client.delete({ table, id, version: prior.version! }), /SNAPSHOT_CHANGED/);
    } finally {
        const row = await read();
        if (row) await client.delete({ table, id, version: row.version! });
        await client.close();
    }
});

test('type-filtered all matches and exact retries cannot include another type', { skip: !process.env.REDIS_TEST_PORT }, async () => {
    const client = await open({
        remote: {
            host: '127.0.0.1',
            port: process.env.REDIS_TEST_PORT!,
            tls: 'Disabled',
            mode: process.env.TEST_MODE ?? 'Standalone',
            master: 'mymaster',
        },
    });
    const prefix = 'dory-filter-' + randomUUID() + ':';
    const table = 'keys';
    const ids: string[] = [];
    const selector = { pattern: prefix + '*' };
    const request = async (plan: object, cursor?: string) => batchPage.parse(await client.invoke({ method: 'planChanges', args: { plan, cursor } }));
    const remove = async (id: string) => {
        const row = (await client.query({ table, id, limit: 1 })).rows[0];
        if (row) await client.delete({ id, table, version: row.version! });
    };
    try {
        const types = ['string', 'hash', 'list', 'set', 'zset', 'stream', ...(process.env.REDIS_JSON ? ['json'] : [])];
        for (const type of types) {
            const id = prefix + type;
            const values = {
                type,
                value: ['json', 'stream'].includes(type) ? '{"event":"test"}' : 'test',
                ...(type === 'hash' ? { field: 'test' } : type === 'json' ? { field: '$' } : type === 'zset' ? { score: 2 } : {}),
            };
            await client.insert({ table, id, values });
            ids.push(id);
        }
        await assert.rejects(request({ action: 'delete', selector, options: { type: 'unsupported' } }), /INVALID_REQUEST/);
        for (const type of types) {
            for (const action of ['delete', 'expire', 'persist']) {
                const options = { type, ...(action === 'expire' && { seconds: 60 }) };
                const found = new Set<string>();
                let cursor: string | undefined;
                do {
                    const page = await request({ action, selector, options }, cursor);
                    for (const item of page.items) found.add(item.id);
                    cursor = page.cursor ?? undefined;
                } while (cursor);
                assert.deepEqual([...found], [prefix + type]);
            }
        }
        const id = prefix + 'hash';
        const plan = { action: 'delete', ids: [id], options: { type: 'hash' } };
        const [snapshot] = (await request(plan)).items;
        assert.ok('version' in snapshot);
        await remove(id);
        await client.insert({ table, id, values: { type: 'string', value: 'replacement' } });
        assert.deepEqual((await request(plan)).items, [{ id, warning: 'differentType' }]);
        await assert.rejects(client.delete({ table, id, version: snapshot.version }), /SNAPSHOT_CHANGED/);
    } finally {
        for (const id of ids) await remove(id);
        await client.close();
    }
});
