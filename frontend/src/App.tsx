import type { MutationCommand, TaskCommand, UpdateParams } from '@getdory/app-protocol';
import { useEffect, useState } from 'react';
import { useDory, useDoryContext, Input, Select } from '@getdory/app-ui';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useText } from './text';

type Item = { field: string; value: string; score?: number };
type Detail = {
    type: string;
    key: string;
    version: string;
    memory: number | null;
    expiresAt: number;
    items: Item[];
    next: string | null;
    preview?: string;
};
type Page = {
    keys: string[];
    cursor: string | null;
    skipped: number;
    rows: { key: string; type: string; ttlSeconds: number }[];
    json: boolean;
    db: number;
    pattern: string;
};
const types = ['string', 'hash', 'list', 'set', 'zset', 'stream', 'json'];
const counts = ['success', 'unchanged', 'skipped', 'failed', 'unknown', 'remaining'] as const;

export default function App() {
    const api = useDory(),
        context = useDoryContext(),
        t = useText(),
        cache = useQueryClient();
    const [pattern, search] = useState(''),
        [draft, input] = useState(''),
        [id, open] = useState(''),
        [creating, create] = useState(false);
    const [selected, choose] = useState<string[]>([]),
        [filter, filterBy] = useState(''),
        [batch, toggle] = useState(false),
        [page, go] = useState(0);
    const [all, match] = useState(false),
        [action, act] = useState('expire'),
        [seconds, ttl] = useState('3600'),
        [history, show] = useState(false);
    const scan = useInfiniteQuery({
        queryKey: ['keys', pattern],
        initialPageParam: '',
        queryFn: ({ pageParam, signal }) =>
            api.driver.invoke<Page>('redisPage', { ...(pattern && { pattern }), cursor: pageParam, metadata: true }, { signal }),
        getNextPageParam: last => last.cursor ?? undefined,
        retry: false,
    });
    const first = scan.data?.pages[0],
        effective = first?.pattern ?? pattern;
    const rows = [...new Map(scan.data?.pages.flatMap(p => p.rows.map(r => [r.key, r] as const))).values()];
    const folders = [...new Set(rows.filter(r => r.key.includes(':')).map(r => r.key.split(':')[0]))].sort();
    const status = useQuery({
        queryKey: ['task', page],
        queryFn: () => api.driver.task({ op: 'status', page }),
        retry: false,
        refetchInterval: q => (q.state.error ? false : ['running', 'scanning', 'stopping'].includes(q.state.data?.task?.status ?? '') ? 1200 : 6000),
    });
    const job = status.data?.task;
    // Refresh after the host finishes each approved slice, not when it accepts the command.
    // Polling also observes jobs completed while the drawer was closed or the workspace was away.
    const settledBatch =
        job && ((job.status === 'ready' && job.offset > 0) || ['done', 'failed', 'stopped'].includes(job.status))
            ? [job.id, job.status, job.offset].join(':')
            : null;
    useEffect(() => {
        if (!settledBatch) return;
        void cache.invalidateQueries({ queryKey: ['keys'] });
        void cache.invalidateQueries({ queryKey: ['detail'] });
        void cache.invalidateQueries({ queryKey: ['history'] });
    }, [cache, settledBatch]);
    const log = useQuery({ queryKey: ['history'], queryFn: () => api.driver.task({ op: 'history' }), enabled: history, retry: false });
    const cmd = useMutation({
        mutationFn: (args: TaskCommand) => api.driver.task(args),
        onSuccess: () => {
            go(0);
            void cache.invalidateQueries({ queryKey: ['task'] });
            void cache.invalidateQueries({ queryKey: ['history'] });
        },
    });
    const scope = effective + (filter ? ' · TYPE ' + filter : '');
    const options = {
        ...(action === 'expire' && { seconds: Number(seconds) }),
        ...(all && filter && { type: filter }),
    };
    const select = (key: string) => {
        open(key);
        create(false);
    };
    const run = (value: string) => {
        input(value);
        search(value);
        filterBy('');
        void cache.invalidateQueries({ queryKey: ['keys', value] });
    };
    return (
        <main>
            <header>
                <strong>Redis Studio</strong>
                <span>
                    {context.connectionName} · DB {first?.db ?? '–'}
                </span>
                <i />
                <button
                    onClick={() => {
                        void scan.refetch();
                        void cache.invalidateQueries({ queryKey: ['detail'] });
                    }}
                >
                    {t('refresh')}
                </button>
                <button onClick={() => toggle(!batch)}>
                    {t('batch')} {job && '· ' + t(job.status)}
                </button>
                <button
                    className="primary"
                    disabled={!status.data}
                    onClick={() => {
                        create(true);
                        open('');
                    }}
                >
                    ＋ {t('create')}
                </button>
            </header>
            <aside>
                <b>{t('folder')}</b>
                <button onClick={() => run('*')}>＊ {t('all')}</button>
                {folders.map(f => (
                    <button key={f} onClick={() => run(f.replace(/[?*\\[\]]/g, '\\$&') + ':*')}>
                        ▸ {f}:
                    </button>
                ))}
            </aside>
            <section className="browser">
                <form
                    onSubmit={e => {
                        e.preventDefault();
                        run(draft);
                    }}
                >
                    <Input placeholder={effective || '*'} value={draft} onChange={e => input(e.target.value)} />
                    <button>{t('search')}</button>
                    <button type="button" disabled={!draft} onClick={() => select(draft)}>
                        {t('exact')}
                    </button>
                </form>
                <div className="bar">
                    <Select value={filter} onChange={e => filterBy(e.target.value)}>
                        <option value="">
                            {t('keys')} · {rows.length}
                        </option>
                        {types.map(k => (
                            <option key={k}>{k}</option>
                        ))}
                    </Select>
                    <i />
                    <button
                        onClick={() => {
                            match(false);
                            toggle(true);
                        }}
                    >
                        {t('chosen')} {selected.length}
                    </button>
                    <button onClick={() => choose([])}>{t('clear')}</button>
                </div>
                <div className="scroll">
                    {rows
                        .filter(r => !filter || r.type === filter)
                        .map(r => (
                            <div className={'row ' + (r.key === id ? 'active' : '')} key={r.key}>
                                <input
                                    aria-label={r.key}
                                    type="checkbox"
                                    checked={selected.includes(r.key)}
                                    onChange={e => choose(e.target.checked ? [...selected, r.key] : selected.filter(k => k !== r.key))}
                                />
                                <button title={r.key} onClick={() => select(r.key)}>
                                    <small>{r.type}</small>
                                    <code>{r.key}</code>
                                    <span>{r.ttlSeconds >= 0 ? r.ttlSeconds + 's' : '∞'}</span>
                                </button>
                            </div>
                        ))}
                    {scan.isError ? (
                        <p role="alert">{t('error')}</p>
                    ) : scan.isFetching ? (
                        <button onClick={() => void cache.cancelQueries({ queryKey: ['keys'] })}>{t('cancel')}</button>
                    ) : scan.hasNextPage ? (
                        <button onClick={() => void scan.fetchNextPage()}>{t('more')}</button>
                    ) : (
                        !rows.length && <p>{t('empty')}</p>
                    )}
                    {!!scan.data?.pages.some(p => p.skipped > 0) && <p>{t('skipped')} · binary / &gt;512 B</p>}
                </div>
            </section>
            <article>
                {!id && !creating ? (
                    <div className="blank">{t('select')}</div>
                ) : (
                    <Editor
                        key={creating ? 'create' : 'key:' + id}
                        id={id}
                        creating={creating}
                        writable={!!status.data}
                        json={!!first?.json}
                        select={select}
                    />
                )}
            </article>
            {batch && (
                <section className="drawer">
                    <div className="bar">
                        <b>{t('batch')}</b>
                        <button
                            onClick={() => {
                                show(!history);
                                void log.refetch();
                            }}
                        >
                            {t('history')}
                        </button>
                        <i />
                        <button onClick={() => toggle(false)}>×</button>
                    </div>
                    {!status.data ? (
                        <p>{t('readonly')}</p>
                    ) : (
                        <>
                            {history &&
                                log.data?.map(r => (
                                    <p key={r.id}>
                                        {r.time} · {t(r.action)} · {t(r.status)} {r.total !== undefined && r.success + '/' + r.total}{' '}
                                        {!!r.unknown && t('unknownCount') + ' ' + r.unknown}
                                    </p>
                                ))}
                            {(!job || ['done', 'failed', 'stopped'].includes(job.status)) && (
                                <>
                                    <Select value={all ? 'all' : 'chosen'} onChange={e => match(e.target.value === 'all')}>
                                        <option value="chosen">
                                            {t('chosen')} · {selected.length}
                                        </option>
                                        <option value="all">
                                            {t('all')} · {scope}
                                        </option>
                                    </Select>
                                    {all && (
                                        <p>
                                            {t('scanNote')} · MATCH <code>{scope}</code>
                                        </p>
                                    )}
                                    <div className="bar">
                                        <Select value={action} onChange={e => act(e.target.value)}>
                                            {['expire', 'persist', 'del'].map(a => (
                                                <option key={a} value={a === 'del' ? 'delete' : a}>
                                                    {t(a)}
                                                </option>
                                            ))}
                                        </Select>
                                        {action === 'expire' && <Input type="number" min={1} value={seconds} onChange={e => ttl(e.target.value)} />}
                                        <button
                                            disabled={cmd.isPending || (all ? !effective : !selected.length)}
                                            onClick={() =>
                                                cmd.mutate({
                                                    op: 'prepare',
                                                    plan: {
                                                        action,
                                                        ...(Object.keys(options).length > 0 && { options }),
                                                        ...(all ? { selector: { pattern: effective } } : { ids: selected }),
                                                    },
                                                })
                                            }
                                        >
                                            {t('prepare')}
                                        </button>
                                    </div>
                                </>
                            )}
                            {job && (
                                <>
                                    <h3>
                                        {t(job.status)} · {t(job.action === 'delete' ? 'del' : job.action)} {job.options?.seconds} · {job.total}
                                    </h3>
                                    <code>
                                        {job.selector?.pattern} {job.options?.type && <>TYPE {job.options.type} · </>}
                                        {job.id}
                                    </code>
                                    <p>
                                        {counts.map(c => (
                                            <span key={c}>
                                                {c === 'unknown' ? t('unknownCount') : t(c)} {job[c]}　
                                            </span>
                                        ))}
                                    </p>
                                    {job.complete &&
                                        ['done', 'failed', 'stopped'].includes(job.status) &&
                                        job.skipped + job.failed + job.remaining > 0 && (
                                            <button disabled={cmd.isPending} onClick={() => cmd.mutate({ op: 'retry', id: job.id })}>
                                                {t('retry')}
                                            </button>
                                        )}
                                    <div className="bar">
                                        {job.status === 'ready' && (
                                            <button
                                                className="primary"
                                                disabled={cmd.isPending}
                                                onClick={() => cmd.mutate({ op: 'confirm', id: job.id, offset: job.offset })}
                                            >
                                                {t('confirm')} {job.offset + 1}–{job.end}
                                            </button>
                                        )}
                                        {['ready', 'scanning', 'running'].includes(job.status) && (
                                            <button onClick={() => cmd.mutate({ op: 'stop', id: job.id })}>{t('stop')}</button>
                                        )}
                                        <i />
                                        <button disabled={!page} onClick={() => go(page - 1)}>
                                            ‹
                                        </button>
                                        {page + 1}
                                        <button
                                            disabled={(page + 1) * 50 >= (job.status === 'ready' ? job.end - job.offset : job.total)}
                                            onClick={() => go(page + 1)}
                                        >
                                            ›
                                        </button>
                                    </div>
                                    {job.items.map(item => (
                                        <button
                                            className="entry"
                                            key={item.id}
                                            onClick={() => {
                                                select(item.id);
                                                toggle(false);
                                            }}
                                        >
                                            <code>{item.id}</code>
                                            <small>{t(item.warning ?? item.outcome ?? '')}</small>
                                        </button>
                                    ))}
                                </>
                            )}
                            {cmd.error && (
                                <p role="alert">
                                    {String(cmd.error)} · {t('error')}
                                </p>
                            )}
                        </>
                    )}
                </section>
            )}
        </main>
    );
}

function Editor({
    id,
    creating,
    writable,
    json,
    select,
}: {
    id: string;
    creating: boolean;
    writable: boolean;
    json: boolean;
    select: (key: string) => void;
}) {
    const api = useDory(),
        cache = useQueryClient(),
        t = useText();
    const [key, name] = useState(id),
        [type, kind] = useState('string'),
        [cursor, move] = useState('0'),
        [large, inspect] = useState(false);
    const query = useQuery({
        queryKey: ['detail', id, cursor, large],
        queryFn: ({ signal }) => api.driver.invoke<Detail>('redisValue', { key: id, cursor, large }, { signal }),
        enabled: !creating,
        retry: false,
        refetchOnWindowFocus: false,
    });
    const d = query.data;
    const [field, path] = useState(''),
        [value, edit] = useState(''),
        [score, rank] = useState('0'),
        [seconds, ttl] = useState('3600'),
        [picked, pick] = useState<Item | null>(null);
    const [snapshot, bind] = useState(''),
        [invalid, error] = useState(false);
    const k = d?.type ?? type;
    const reset = () => {
        path('');
        edit('');
        rank('0');
        pick(null);
        bind('');
        error(false);
    };
    const write = useMutation({
        mutationFn: (change: MutationCommand) => api.driver.mutate(change),
        onSuccess: result => {
            reset();
            move('0');
            void cache.invalidateQueries({ queryKey: ['keys'] });
            void cache.invalidateQueries({ queryKey: ['detail'] });
            if (creating && result.verdict === 'matched') select(key);
        },
    });
    const save = (values?: UpdateParams['values']) => {
        const target = { table: 'keys', id: key };
        if (creating && values) write.mutate({ method: 'insert', params: { ...target, values } });
        else if (d) {
            const params = { ...target, version: d.version };
            write.mutate(values ? { method: 'update', params: { ...params, values } } : { method: 'delete', params });
        }
    };
    const update = (op: string) =>
        save({
            op,
            ...(creating && { type: k }),
            ...(k === 'json' ? { field: field || '$' } : k === 'hash' || k === 'list' || picked ? { field } : {}),
            ...(k === 'zset' && { score: Number(score) }),
            ...(op !== 'remove' && { value }),
        });
    if (!creating && !d) return <p>{query.isError ? t('error') : '…'}</p>;
    if (k === 'none') return <p>{write.data?.verdict === 'matched' ? t('success') : t('missing')}</p>;
    const locked = !writable || write.isPending || ['readonly', 'large'].includes(d?.version ?? '') || !!(snapshot && snapshot !== d?.version);
    return (
        <>
            {creating ? (
                <div className="bar">
                    <Input placeholder="Key" value={key} onChange={e => name(e.target.value)} />
                    <Select
                        value={type}
                        onChange={e => {
                            kind(e.target.value);
                            reset();
                        }}
                    >
                        {types
                            .filter(k => json || k !== 'json')
                            .map(k => (
                                <option key={k}>{k}</option>
                            ))}
                    </Select>
                </div>
            ) : (
                <>
                    <h3>{key}</h3>
                    <div className="bar">
                        <b>{k}</b> {d?.memory} B · TTL {d?.expiresAt === -1 ? '∞' : new Date(d!.expiresAt).toLocaleString()}
                        <i />
                        <button disabled={locked} className="danger" onClick={() => save()}>
                            {t('del')}
                        </button>
                    </div>
                    <div className="bar">
                        <Input type="number" min={1} value={seconds} onChange={e => ttl(e.target.value)} />
                        <button
                            disabled={locked || Number(seconds) <= 0}
                            onClick={() => save({ op: 'expiry', expiresAt: Date.now() + Number(seconds) * 1000 })}
                        >
                            {t('expire')}
                        </button>
                        <button disabled={locked || d?.expiresAt === -1} onClick={() => save({ op: 'expiry', expiresAt: -1 })}>
                            {t('persist')}
                        </button>
                    </div>
                    {d?.items.map((item, i) => (
                        <button
                            key={i}
                            className={'entry ' + (item === picked ? 'active' : '')}
                            onClick={() => {
                                pick(item);
                                bind(d.version);
                                path(item.field);
                                edit(k === 'stream' ? '' : item.value);
                                rank(String(item.score ?? 0));
                            }}
                        >
                            <strong>{item.field || k}</strong>
                            <code>{item.value || '""'}</code>
                            <span>{item.score}</span>
                        </button>
                    ))}
                    {cursor !== '0' && (
                        <button
                            onClick={() => {
                                reset();
                                move('0');
                            }}
                        >
                            «
                        </button>
                    )}{' '}
                    {d?.next && (
                        <button
                            onClick={() => {
                                reset();
                                move(d.next!);
                            }}
                        >
                            {t('more')}
                        </button>
                    )}
                    {d?.preview && <pre>{d.preview}</pre>}
                    {locked && (
                        <p>
                            {writable ? t('protected') : t('readonly')}{' '}
                            {d?.version === 'large' && !large && <button onClick={() => inspect(true)}>{t('recheck')}</button>}
                        </p>
                    )}
                </>
            )}
            {k === 'stream' && <p>{t('stream')}</p>}
            <fieldset disabled={locked}>
                <legend>{creating ? t('create') : t('keep')}</legend>
                {['hash', 'json'].includes(k) && (
                    <Input
                        placeholder={k === 'json' ? '$.path' : t('field')}
                        value={field}
                        disabled={(k === 'json' && creating) || (k === 'hash' && !!picked)}
                        onChange={e => {
                            path(e.target.value);
                            if (k === 'json' && picked) {
                                edit('');
                                pick(null);
                            }
                        }}
                    />
                )}
                {picked && k !== 'stream' && (
                    <pre>
                        {picked.field}　{picked.value}
                    </pre>
                )}
                {k === 'zset' && <Input type="number" aria-label="Score" value={score} onChange={e => rank(e.target.value)} />}
                <textarea
                    aria-label={t('value')}
                    placeholder={k === 'stream' ? '{"field":"value"}' : t('value')}
                    value={value}
                    onChange={e => {
                        if (!snapshot) bind(d?.version ?? '');
                        edit(e.target.value);
                        error(false);
                    }}
                />
                <div className="bar">
                    {['string', 'json'].includes(k) && (
                        <button
                            onClick={() => {
                                try {
                                    edit(JSON.stringify(JSON.parse(value), null, 2));
                                } catch {
                                    error(true);
                                }
                            }}
                        >
                            {t('format')}
                        </button>
                    )}
                    {invalid && 'Invalid JSON'}
                    {!creating && picked && <button onClick={reset}>{t('cancel')}</button>}
                    <i />
                    {!creating && k !== 'string' && (picked || (k === 'json' && field)) && (
                        <button className="danger" onClick={() => update('remove')}>
                            {t('remove')}
                        </button>
                    )}
                    {!creating && k === 'list' && (
                        <>
                            <button onClick={() => update('prepend')}>{t('prepend')}</button>
                            {picked && <button onClick={() => update('before')}>{t('before')}</button>}
                            <button onClick={() => update('append')}>{t('append')}</button>
                        </>
                    )}
                    {(k !== 'list' || creating || picked) && (
                        <button
                            className="primary"
                            disabled={!key || (!creating && k === 'string' && !picked)}
                            onClick={() => update(k === 'stream' ? 'append' : 'set')}
                        >
                            {creating ? t('create') : k === 'stream' ? t('append') : picked ? t('save') : t('add')}
                        </button>
                    )}
                </div>
            </fieldset>
            {write.error && (
                <p role="alert">
                    {String(write.error)} · {t('error')}
                </p>
            )}
            {write.data && (
                <p>{write.data.verdict === 'matched' ? t('success') : write.data.verdict === 'unchanged' ? t('unchanged') : t('unknown')}</p>
            )}
        </>
    );
}
