import { Cluster, Redis, type RedisOptions } from 'ioredis';
import type { RemoteValues } from '@getdory/app-protocol';
import { address, checked, invalid } from './shared.ts';

export type Client = Redis | Cluster;

export function clientFor(remote: RemoteValues): Client {
    const { host, port, tls } = address(remote);
    const db = Number(remote.database || 0);
    if (!Number.isSafeInteger(db) || db < 0) invalid();
    const options: RedisOptions = {
        db,
        username: remote.username,
        password: remote.password,
        tls,
        lazyConnect: true,
        enableReadyCheck: false,
        connectTimeout: 8000,
        commandTimeout: 10000,
        retryStrategy: () => null,
        maxRetriesPerRequest: 0,
        autoResendUnfulfilledCommands: false,
    };
    const mode = remote.mode || 'Standalone';
    if (mode === 'Standalone') return new Redis({ ...options, host, port });
    const nodes = [
        { host, port },
        ...(remote.nodes || '')
            .split(/[\n,]+/)
            .filter(s => s.trim())
            .map(line => {
                const m = /^([a-zA-Z0-9.-]+):(\d+)$/.exec(line.trim());
                if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) invalid();
                return { host: m[1], port: Number(m[2]) };
            }),
    ];
    if (nodes.length > 64) invalid();
    if (mode === 'Sentinel') {
        const secure = remote.sentinelTLS === 'true';
        if (!secure && remote.sentinelPassword) invalid();
        return new Redis({
            ...options,
            sentinels: nodes,
            name: checked(remote.master),
            role: 'master',
            sentinelUsername: remote.sentinelUser,
            sentinelPassword: remote.sentinelPassword,
            enableTLSForSentinelMode: secure,
            sentinelTLS: secure ? (tls ?? { rejectUnauthorized: true }) : undefined,
            sentinelRetryStrategy: () => null,
        });
    }
    if (mode !== 'Cluster' || db !== 0) invalid();
    return new Cluster(nodes, {
        lazyConnect: true,
        redisOptions: options,
        clusterRetryStrategy: () => null,
        maxRedirections: 4,
        ...(tls ? { dnsLookup: (addr, cb) => cb(null, addr) } : {}),
    });
}
