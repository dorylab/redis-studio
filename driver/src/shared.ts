import type { RemoteValues } from '@getdory/app-protocol';

export function invalid(): never {
    throw Error('INVALID_REQUEST');
}

export function checked(text: unknown): string {
    if (typeof text !== 'string' || !text.trim() || text.length > 1024 || /[\x00-\x1f\\]/.test(text)) invalid();
    return text;
}

export async function safe<T>(signal: AbortSignal, action: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    try {
        const result = await action();
        signal.throwIfAborted();
        return result;
    } catch (error) {
        signal.throwIfAborted();
        if (
            error instanceof Error &&
            ['INVALID_REQUEST', 'TLS_FAILED', 'SQL_READ_ONLY', 'FORBIDDEN', 'SNAPSHOT_CHANGED', 'RESULT_ROW_TOO_LARGE', 'CANCELLED'].includes(
                error.message,
            )
        )
            throw error;
        throw Error('DRIVER_ERROR');
    }
}

export function address(remote: RemoteValues) {
    const host = checked(remote.host);
    const port = Number(remote.port);
    if (!/^[a-zA-Z0-9.:-]+$/.test(host) || !Number.isInteger(port) || port < 1 || port > 65535 || !['Verify', 'Disabled'].includes(remote.tls))
        invalid();
    const tls = remote.tls === 'Verify' ? { rejectUnauthorized: true, ...(remote.ca && { ca: remote.ca }) } : undefined;
    return { host, port, tls };
}

export function subset(names: string[], requested?: string[]) {
    if (requested?.some(key => !names.includes(key))) invalid();
    return requested ?? names;
}
