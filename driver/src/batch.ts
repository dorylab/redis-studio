import { type BatchPage } from '@getdory/app-protocol';
import { z } from 'zod';
import { scanPage } from './browse.ts';
import { keyName, kind, version } from './changes.ts';
import type { Client } from './client.ts';
import { invalid } from './shared.ts';

const selection = z
    .strictObject({
        action: z.enum(['persist', 'expire', 'delete']),
        // The generic host carries options into exact-ID rechecks and retries, but drops the selector.
        options: z.strictObject({ seconds: z.int().positive().max(2147483647).optional(), type: kind.optional() }).optional(),
        ids: z.array(keyName).min(1).max(50).optional(),
        selector: z.strictObject({ pattern: z.string().min(1).max(1024) }).optional(),
    })
    .refine(p => !!p.ids !== !!p.selector && (p.action === 'expire') === (p.options?.seconds !== undefined));
const request = z.strictObject({ plan: selection, cursor: z.string().max(128).optional() });

// The planner only reads. The host freezes this template, then invokes the same
// guarded single-record operations used by the editor for approved items.
export async function planChanges(c: Client, input: unknown): Promise<BatchPage> {
    const parsed = request.safeParse(input);
    if (!parsed.success) invalid();
    const { plan, cursor } = parsed.data;
    if (plan.ids && cursor) invalid();
    const page = plan.selector ? await scanPage(c, plan.selector.pattern, cursor, true) : { keys: plan.ids!, cursor: null, skipped: 0 };
    if (page.skipped) throw Error('SNAPSHOT_CHANGED');
    const items: BatchPage['items'] = [];
    for (let i = 0; i < page.keys.length; i += 20) {
        const chunk = await Promise.all(
            page.keys.slice(i, i + 20).map(async id => {
                const token = await version(c, id, false, plan.options?.type).catch(() => 'error');
                return /^[a-f0-9]{40}:-?\d+(?::\d+)?$/.test(token) ? { id, version: token } : { id, warning: token };
            }),
        );
        // Exact-ID replies must preserve order and length, including skipped items.
        for (const item of chunk) {
            if (plan.selector && item.warning === 'differentType') continue;
            items.push(item);
        }
    }
    const mutation: BatchPage['mutation'] =
        plan.action === 'delete'
            ? { table: 'keys', method: 'delete' }
            : plan.options?.seconds !== undefined
              ? { table: 'keys', method: 'update', values: { op: 'expiry' }, timeOffsetsMs: { expiresAt: plan.options.seconds * 1000 } }
              : { table: 'keys', method: 'update', values: { op: 'expiry', expiresAt: -1 } };
    return { items, mutation, cursor: page.cursor };
}
