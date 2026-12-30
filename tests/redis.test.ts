import assert from 'node:assert/strict';
import test from 'node:test';
import { open } from '../driver/src/index.ts';

test('rejects an invalid logical database', async () => {
    const invalid = { remote: { host: 'localhost', port: '6379', tls: 'Disabled', database: '-1' } };
    await assert.rejects(open(invalid), /INVALID_REQUEST/);
});
test('a live key scan remains partial and arbitrary commands are denied', { skip: !process.env.REDIS_TEST_PORT }, async () => {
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
        const page = await session.scan({ table: 'keys', offset: 0, limit: 5 });
        assert.equal(page.partial, true);
        const result = await session.invoke({ method: 'inspectKeys', args: { keys: ['dory-test-missing'] } });
        assert.equal((result as { scope: string }).scope, 'complete');
        await assert.rejects(session.invoke({ method: 'inspectKeys', args: { keys: Array(21).fill('a') } }), /INVALID_REQUEST/);
        await assert.rejects(session.invoke({ method: 'command', args: {} }), /FORBIDDEN/);
    } finally {
        await session.close();
    }
});
