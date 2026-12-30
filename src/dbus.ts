/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 * SPDX-License-Identifier: Apache-2.0
 */

export interface ClosableDBusClient {
    close(problem?: string): void;
    call(
        path: string,
        iface: string,
        method: string,
        args?: unknown[],
        options?: object
    ): Promise<unknown[]>;
}

/** Make one D-Bus call and always release its Cockpit channel afterward. */
export async function callAndClose(
    client: ClosableDBusClient,
    path: string,
    iface: string,
    method: string,
    args?: unknown[],
    signal?: AbortSignal
): Promise<unknown[]> {
    const close = () => client.close();
    if (signal?.aborted) {
        close();
        throw new Error('Cancelled');
    }
    signal?.addEventListener('abort', close);
    try {
        return await client.call(path, iface, method, args, { timeout: 10000 });
    } finally {
        signal?.removeEventListener('abort', close);
        if (!signal?.aborted) close();
    }
}
