/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 *
 * Parse and serialize systemd EnvironmentFile-style key=value lines while
 * preserving comments, blanks, unknown variables, and export prefixes.
 */

import type { EnvVarDefinition } from './types';

type Original = { text: string; value: string; prefix: string; quote: string; suffix: string };

export type DefaultEnvLine =
    | { kind: 'raw'; text: string }
    | { kind: 'known'; key: string; exportVar: boolean; original?: Original }
    | { kind: 'unknown'; text: string };

function checkLine(value: string) {
    if (/[\r\n\0]/.test(value))
        throw new Error('Line breaks and NUL are not allowed.');
}

// Support one physical line per assignment. Never interpret the next line of a
// continuation as an independent setting, even for an unfamiliar variable.
function readValue(raw: string) {
    const quote = raw[0] === '"' || raw[0] === "'" ? raw[0] : '';
    let value = '';
    let pending = '';
    for (let i = quote.length; i < raw.length; i++) {
        const ch = raw[i];
        if (ch === quote) {
            const suffix = raw.slice(i + 1);
            if (!/^(?:[ \t]+[#;].*|[ \t]*)$/.test(suffix))
                throw new Error('Unexpected text after closing quote.');
            return { value, suffix };
        }
        if (!quote && (ch === ' ' || ch === '\t')) {
            pending += ch;
            continue;
        }
        if (pending && (ch === '#' || ch === ';'))
            return { value, suffix: pending + raw.slice(i) };
        value += pending;
        pending = '';
        if (ch === '\\' && quote !== "'") {
            const next = raw[++i];
            if (!next)
                throw new Error('Unsupported continuation or trailing escape.');
            if (quote && !'\\"$`'.includes(next)) value += '\\';
            value += next;
        } else {
            value += ch;
        }
    }
    if (quote) throw new Error('Unterminated quoted value.');
    return { value, suffix: pending };
}

export function shellQuoteValue(value: string, def: EnvVarDefinition | undefined): string {
    checkLine(value);
    const force = def?.requiresQuoting === true;
    const needs =
        force ||
        value === '' ||
        /[\s#'"$`\\]/.test(value) ||
        /[^\w@%+=:,./-]/i.test(value);
    if (!needs)
        return value;
    const escaped = value
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"')
            .replace(/\$/g, '\\$')
            .replace(/`/g, '\\`');
    return `"${escaped}"`;
}

export function parseEnvDefault(
    content: string,
    knownKeys: Set<string>
): { lines: DefaultEnvLine[]; values: Record<string, string> } {
    const values: Record<string, string> = Object.create(null);
    const lines: DefaultEnvLine[] = [];
    const rawLines = content.split('\n');
    rawLines.forEach((text, index) => {
        // Retain the CR on each original line so mixed endings survive edits.
        const line = index < rawLines.length - 1 ? text.replace(/\r$/, '') : text;
        try {
            checkLine(line);
            const match = /^([ \t]*(export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*)(.*)$/s.exec(line);
            if (!match) {
                if (!/^[ \t]*[#;]/.test(line) && line.endsWith('\\'))
                    throw new Error('Unsupported continuation.');
                lines.push({ kind: 'raw', text });
                return;
            }
            const [, prefix, exp, key, raw] = match;
            const emptyComment = /[ \t]$/.test(prefix) && /^[#;]/.test(raw);
            const { value, suffix } = emptyComment ? { value: '', suffix: ' ' + raw } : readValue(raw);
            if (!knownKeys.has(key)) {
                lines.push({ kind: 'unknown', text });
                return;
            }
            const quote = /^['"]/.test(raw) ? raw[0] : '';
            const original = { text, prefix, value, quote, suffix: suffix + text.slice(line.length) };
            values[key] = value;
            lines.push({ kind: 'known', key, exportVar: !!exp, original });
        } catch (error) {
            throw new Error('Line ' + (index + 1) + ': ' + (error as Error).message);
        }
    });
    return { lines, values };
}

function shouldAppendKey(key: string, value: string, def: EnvVarDefinition | undefined): boolean {
    if (!def)
        return value !== '';
    if (def.required === true)
        return true;
    return value !== (def.defaultValue ?? '');
}

export function serializeEnvDefault(
    lines: DefaultEnvLine[],
    form: Record<string, string>,
    confParams: Record<string, EnvVarDefinition>,
    addedByComment: string = '# Added by Cockpit'
): string {
    const effective = new Map<string, number>();
    lines.forEach((item, index) => {
        if (item.kind === 'known') effective.set(item.key, index);
    });

    const out = lines.map((item, index) => {
        if (item.kind !== 'known') return item.text;
        const { key, original } = item;
        const value = form[key] ?? '';
        if (!original)
            return (item.exportVar ? 'export ' : '') + key + '=' + shellQuoteValue(value, confParams[key]);
        if (index !== effective.get(key) || !(key in form) || value === original.value)
            return original.text;
        checkLine(value);
        const { prefix, quote, suffix } = original;
        if (quote === "'" && !value.includes("'")) return prefix + "'" + value + "'" + suffix;
        const def = quote ? { ...confParams[key], requiresQuoting: true } : confParams[key];
        return prefix + shellQuoteValue(value, def) + suffix;
    });
    const toAppend: string[] = [];
    for (const key of Object.keys(confParams)) {
        if (effective.has(key))
            continue;
        const v = form[key] ?? confParams[key]?.defaultValue ?? '';
        if (!shouldAppendKey(key, v, confParams[key]))
            continue;
        if (!/^[A-Za-z_]\w*$/.test(key)) throw new Error('Invalid environment key.');
        const def = confParams[key];
        toAppend.push(`${key}=${shellQuoteValue(v, def)}`);
    }

    const text = out.join('\n');
    if (!toAppend.length) return text;
    checkLine(addedByComment);
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    const terminated = text.endsWith('\n');
    const separator = !text || /\n\r?\n$/.test(text) ? '' : terminated ? eol : eol + eol;
    return text + separator + [addedByComment, ...toAppend].join(eol) + (terminated ? eol : '');
}

/** Render for display only. Mask duplicates, commented defaults and unknown secrets too. */
export function previewEnvDefault(
    lines: DefaultEnvLine[],
    form: Record<string, string>,
    confParams: Record<string, EnvVarDefinition>,
    addedByComment?: string
): string {
    return serializeEnvDefault(lines, form, confParams, addedByComment)
            .replace(/[^\r\n]+/g, line => {
                for (const match of line.matchAll(/\b(\w+)[ \t]*=/g)) {
                    const key = match[1];
                    if (confParams[key]?.secret || /pass(?:word|phrase|code|wd)?|secret|token|api_?key|private_?key/i.test(key))
                        return line.slice(0, match.index + match[0].length) + '[redacted]';
                }
                return line;
            });
}

export function defaultFormFromConf(confParams: Record<string, EnvVarDefinition>): Record<string, string> {
    return Object.fromEntries(Object.entries(confParams).map(([k, d]) => [k, d.defaultValue]));
}

export function mergeFormValues(
    base: Record<string, string>,
    fromFile: Record<string, string>
): Record<string, string> {
    return { ...base, ...fromFile };
}
