/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import cockpit from 'cockpit';
import { installScript } from './tlsInstaller';

const names = { cert: 'client.crt', key: 'client.key', ca: 'ca.crt' };
type Kind = keyof typeof names;
type Files = Record<Kind, File | undefined>;

function validatePem(kind: Kind, text: string) {
    const invalid = new Error('Expected ' + (kind === 'key' ? 'one PEM private key.' : 'PEM certificates only.'));
    if (/[^ -~\n]/.test(text)) throw invalid;
    let count = 0;
    let rest = text.trim();
    while (rest) {
        const block = /^-----BEGIN ([A-Z0-9 ]+)-----\n([\s\S]*?)\n-----END \1-----(?:\n|$)/.exec(rest);
        if (!block) throw invalid;
        const [, label, body] = block;
        if (kind === 'key') {
            if (count || !/^(?:(?:RSA|EC|DSA|ENCRYPTED) )?PRIVATE KEY$/.test(label)) throw invalid;
        } else if (label !== 'CERTIFICATE') throw invalid;

        const encoded = body.replace(/\n/g, '');
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 || btoa(atob(encoded)) !== encoded)
            throw invalid;
        count++;
        rest = rest.slice(block[0].length).trimStart();
    }
    if (!count) throw invalid;
}

function readPem(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Cannot read file.'));
        reader.readAsText(file, 'UTF-8');
    });
}

export async function installTls(files: Files, tlsDir: string, group: string, password: string) {
    const paths: Partial<Record<Kind, string>> = {};
    const input: Partial<Record<Kind | 'password', string>> = {};
    for (const kind of Object.keys(names) as Kind[]) {
        const file = files[kind];
        if (!file) continue;
        if (!file.size || file.size > 1024 * 1024)
            throw new Error(names[kind] + ': choose a non-empty PEM file up to 1 MiB.');
        const raw = await readPem(file);
        if (raw.length !== file.size) throw new Error('Expected ASCII PEM encoding.');
        const text = raw.replace(/\r\n/g, '\n');
        validatePem(kind, text);
        input[kind] = text.trim() + '\n';
        paths[kind] = tlsDir + '/' + names[kind];
    }
    if (input.key || input.cert) input.password = password;

    // No elevated process until all selected files pass preflight. Never put
    // PEM contents or a passphrase in argv or the environment.
    await cockpit.spawn(['/usr/bin/python3', '-I', '-c', installScript, tlsDir, group],
                        { superuser: 'require', err: 'message' })
            .input(JSON.stringify(input));
    return paths;
}
