/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import cockpit from 'cockpit';
import { parseEnvDefault, serializeEnvDefault } from './envDefaultFile';
import type { EnvVarDefinition } from './types';

type Params = Record<string, EnvVarDefinition>;
export type EnvSnapshot = ReturnType<typeof parseEnvDefault> & {
    readonly path: string;
    readonly tag: string;
    readonly params: Params;
};

/** The initial watch event, unlike awaiting read(), includes the revision tag. */
export async function readEnvDefault(path: string, params: Params): Promise<EnvSnapshot> {
    const file = cockpit.file(path, { superuser: 'try' });
    let watch: { remove(): void } | undefined;
    try {
        const [content, tag] = await new Promise<[string, string]>((resolve, reject) => {
            watch = file.watch((data, revision, error) => {
                if (error) reject(error);
                else if (!revision || (data === null) !== (revision === '-'))
                    reject(new Error('Missing file data or revision. Reload before saving.'));
                else resolve([data ?? '', revision]);
            });
        });
        return { path, tag, params, ...parseEnvDefault(content, new Set(Object.keys(params))) };
    } finally {
        watch?.remove();
        file.close();
    }
}

/** Never retry a change-conflict with an unconditional write. */
export async function saveEnvDefault(
    snapshot: EnvSnapshot,
    form: Record<string, string>,
    addedByComment?: string
): Promise<EnvSnapshot> {
    const { path, params, lines, tag } = snapshot;
    if (!tag) throw new Error('Reload before saving.');
    const content = serializeEnvDefault(lines, form, params, addedByComment);
    const parsed = parseEnvDefault(content, new Set(Object.keys(params)));
    const file = cockpit.file(path, { superuser: 'try' });
    try {
        const revision = await file.replace(content, tag);
        return { path, tag: revision, params, ...parsed };
    } finally {
        file.close();
    }
}
