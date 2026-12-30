import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { invalid } from './shared.ts';
import type { Client } from './client.ts';

export const keyName = z
    .string()
    .min(1)
    .max(512)
    .refine(k => Buffer.byteLength(k) <= 512);
const text = z.string().max(262144);
export const kind = z.enum(['string', 'hash', 'list', 'set', 'zset', 'stream', 'json']);
const input = z.strictObject({
    type: kind.optional(),
    op: z.enum(['set', 'remove', 'append', 'prepend', 'before', 'expiry']).optional(),
    value: text.optional(),
    field: text.optional(),
    score: z.number().finite().optional(),
    expiresAt: z.int().optional(),
});

// Keep the guard and mutation in the same Redis turn. DUMP excludes expiration.
// Large or unmeasurable records never enter an unbounded serialization.
function guard(large: boolean) {
    const max = large ? 8388608 : 1048576;
    return `
local k=KEYS[1]
local function version()
 local size=redis.call('MEMORY','USAGE',k)
 if not size then return 'missing' end
 if size>${max} then return 'large' end
 local v=redis.call('DUMP',k)
 if not v or #v>${max} then return 'large' end
 local suffix=''
 if redis.call('TYPE',k).ok=='list' then suffix=':'..redis.call('LLEN',k) end
 return ${large ? "'individual-'.." : ''}redis.sha1hex(v)..':'..redis.call('PEXPIRETIME',k)..suffix
end
`;
}
export async function version(c: Client, key: string, large = false, type?: z.infer<typeof kind>) {
    // Bind the type check to the snapshot in a single Redis turn. A separate TYPE can race a replacement.
    const check = type ? "if redis.call('TYPE',k).ok~=ARGV[1] then return 'differentType' end " : '';
    return z.string().parse(await c.eval(guard(large) + check + 'return version()', 1, key, type === 'json' ? 'ReJSON-RL' : (type ?? '')));
}
const mutate = `
local before=version()
if before=='large' or before~=ARGV[1] then return -1 end
local op=ARGV[2]
local field=ARGV[3]
local val=ARGV[4]
local score=ARGV[5]
local t=redis.call('TYPE',k).ok
if op=='create' then
 if t~='none' then return -1 end
 t=ARGV[6]
 op='set'
end
if t=='none' or t~=ARGV[6] then return -1 end
if op=='delete' then return redis.call('UNLINK',k) end
if op=='expiry' then
 if val=='-1' then return redis.call('PERSIST',k) end
 local now=redis.call('TIME')
 if tonumber(val)<=tonumber(now[1])*1000+tonumber(now[2])/1000 then return -1 end
 return redis.call('PEXPIREAT',k,val)
end
if t=='string' and op=='set' then redis.call('SET',k,val,'KEEPTTL')
elseif t=='hash' then
 if op=='remove' then return redis.call('HDEL',k,field) end
 redis.call('HSET',k,field,val)
elseif t=='list' then
 if op=='append' or before=='missing' then redis.call('RPUSH',k,val)
 elseif op=='prepend' then redis.call('LPUSH',k,val)
 elseif op=='before' then
 local marker=ARGV[7]
 local prior=redis.call('LINDEX',k,field)
 if not prior or not redis.acl_check_cmd('LINSERT',k,'BEFORE',marker,val) or redis.call('LPOS',k,marker) then return -1 end
 redis.call('LSET',k,field,marker)
 redis.call('LINSERT',k,'BEFORE',marker,val)
 redis.call('LSET',k,tonumber(field)+1,prior)
 elseif op=='remove' then
  local marker=ARGV[7]
  if not redis.acl_check_cmd('LREM',k,'1',marker) or redis.call('LPOS',k,marker) then return -1 end
  redis.call('LSET',k,field,marker)
  redis.call('LREM',k,1,marker)
 else redis.call('LSET',k,field,val) end
elseif t=='set' or t=='zset' then
 local remove=t=='set' and 'SREM' or 'ZREM'
 if op=='remove' then return redis.call(remove,k,field) end
 local replace=ARGV[8]=='1' and field~=val
 if replace then
  if not redis.acl_check_cmd(remove,k,field) then return -1 end
  if t=='set' and (redis.call('SISMEMBER',k,val)==1 or redis.call('SISMEMBER',k,field)==0) then return -1 end
  if t=='zset' and (redis.call('ZSCORE',k,val) or not redis.call('ZSCORE',k,field)) then return -1 end
 end
 if t=='set' then redis.call('SADD',k,val) else redis.call('ZADD',k,score,val) end
 if replace then redis.call(remove,k,field) end
elseif t=='stream' then
 if op=='remove' then return redis.call('XDEL',k,field) end
 redis.call('XADD',k,'*',unpack(cjson.decode(val)))
elseif t=='ReJSON-RL' or t=='json' then
 if op=='remove' then return redis.call('JSON.DEL',k,field) end
 if not redis.call('JSON.SET',k,field,val) then return -1 end
else return -1 end
return 1`;

export async function change(c: Client, key: string, expected: string, values: unknown, mode: 'insert' | 'update' | 'delete') {
    const args = input.parse(values);
    const op = mode === 'insert' ? 'create' : mode === 'delete' ? 'delete' : (args.op ?? 'set');
    if ((op === 'create') !== (expected === 'missing') || !expected || expected === 'large') invalid();
    const type = op === 'create' ? args.type : await c.type(key);
    if (!type || type === 'none') throw Error('SNAPSHOT_CHANGED');
    const field = args.field ?? '';
    let value = args.value ?? '';
    if (op === 'expiry') {
        if (args.expiresAt === undefined || (args.expiresAt !== -1 && args.expiresAt <= Date.now())) invalid();
        value = String(args.expiresAt);
    } else if (op !== 'delete') {
        if (op !== 'remove' && args.value === undefined) invalid();
        if (['append', 'prepend', 'before'].includes(op) && type !== 'list' && !(type === 'stream' && op === 'append')) invalid();
        if (op === 'remove' && (args.field === undefined || type === 'string')) invalid();
        if (type === 'hash' && args.field === undefined) invalid();
        if (type === 'list' && ['set', 'remove', 'before'].includes(op) && !/^\d+$/.test(field)) invalid();
        if (type === 'zset' && op !== 'remove' && args.score === undefined) invalid();
        if (type === 'stream' && op !== 'remove') {
            if (op !== 'create' && op !== 'append') invalid();
            const pairs = Object.entries(z.record(z.string(), z.string()).parse(JSON.parse(value)));
            if (!pairs.length || pairs.length > 256) invalid();
            value = JSON.stringify(pairs.flat());
        }
        if (type === 'json' || type === 'ReJSON-RL') {
            if (!/^\$(?:\.[a-zA-Z_][\w]*|\[\d+\])*$/.test(field) || (op === 'create' && field !== '$') || (op === 'remove' && field === '$'))
                invalid();
            if (op !== 'remove') JSON.parse(value);
        }
    }
    const affected = await c.eval(
        guard(expected.startsWith('individual-')) + mutate,
        1,
        key,
        expected,
        op,
        field,
        value,
        String(args.score ?? 0),
        type,
        randomUUID(),
        args.field !== undefined && mode === 'update' ? '1' : '0',
    );
    if (affected === -1) throw Error('SNAPSHOT_CHANGED');
    return { affected: z.number().min(0).max(1).parse(affected) };
}
