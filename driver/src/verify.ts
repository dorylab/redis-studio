import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { type Client } from './client.ts';
import { keyName } from './changes.ts';

// Only return a verdict, never disclose another key or an unbounded reply.
export async function verify(c: Client, args: Record<string, unknown>) {
    const key = keyName.parse(args.id);
    const values = z.record(z.string(), z.unknown()).parse(args.values ?? {});
    const field = z.string().parse(values.field ?? '');
    const value = z.string().parse(values.value ?? '');
    const remove = values.op === 'remove';
    const type = await c.type(key);
    const result = (match: boolean) => ({ verdict: match ? 'matched' : 'mismatch' });
    if (args.method === 'delete') return result(type === 'none');
    if (values.op === 'expiry') return result((await c.pexpiretime(key)) === values.expiresAt);
    if (type === 'none') return remove ? result(true) : { verdict: 'inconclusive' };
    switch (type) {
        case 'string':
            return result((await c.strlen(key)) === Buffer.byteLength(value) && (await c.getrange(key, 0, Buffer.byteLength(value))) === value);
        case 'hash':
            return result((await c.hget(key, field)) === (remove ? null : value));
        case 'set':
        case 'zset': {
            const has = async (member: string) => (type === 'set' ? !!(await c.sismember(key, member)) : (await c.zscore(key, member)) !== null);
            if (remove) return result(!(await has(field)));
            if (values.field !== undefined && field !== value && (await has(field))) return result(false);
            return result((await has(value)) && (type === 'set' || Number(await c.zscore(key, value)) === values.score));
        }
        case 'list': {
            if (remove) {
                const count = Number(String(args.version).split(':')[2]);
                return Number.isSafeInteger(count) && (await c.llen(key)) === count - 1 ? result(true) : { verdict: 'inconclusive' };
            }
            const index = values.op === 'append' ? -1 : values.op === 'prepend' || args.method === 'insert' ? 0 : Number(field);
            return result((await c.lindex(key, index)) === value);
        }
        case 'stream': {
            if (remove) return result(!(await c.xrange(key, field, field, 'COUNT', 1)).length);
            const [entry] = await c.xrevrange(key, '+', '-', 'COUNT', 1);
            return result(!!entry && isDeepStrictEqual(entry[1], Object.entries(JSON.parse(value)).flat()));
        }
        case 'ReJSON-RL': {
            if (!/^\$(?:\.[a-zA-Z_][\w]*|\[\d+\])*$/.test(field)) return { verdict: 'inconclusive' };
            if (remove && field.endsWith(']')) return { verdict: 'inconclusive' };
            const raw = z.string().parse(await c.call('JSON.GET', key, field));
            return result(isDeepStrictEqual(JSON.parse(raw), remove ? [] : [JSON.parse(value)]));
        }
        default:
            return { verdict: 'inconclusive' };
    }
}
