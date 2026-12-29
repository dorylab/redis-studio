import assert from 'node:assert/strict';
import test from 'node:test';
import { manifestSchema } from '@getdory/app-protocol';
import { hello, open } from '../driver/src/index.ts';
import manifest from '../dory.manifest.json' with { type: 'json' };

test('the handshake and remote manifest only declare reads', () => {
    const app = manifestSchema.parse(manifest);
    assert.equal(app.type, 'datasource');
    assert.deepEqual(hello().capabilities, manifest.driver.capabilities);
    assert.deepEqual(hello().methods, manifest.driver.methods);
    assert.ok(!hello().capabilities.some(c => /write|update|insert|delete/.test(c)));
});
test('bad configuration and cancellation never open a session', async () => {
    await assert.rejects(open({ remote: {} }), /INVALID_REQUEST/);
    await assert.rejects(open({ remote: {} }, AbortSignal.abort()), { name: 'AbortError' });
});
