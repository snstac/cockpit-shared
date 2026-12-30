/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import { describe, expect, it } from 'vitest';

import {
    defaultFormFromConf,
    mergeFormValues,
    parseEnvDefault,
    previewEnvDefault,
    serializeEnvDefault,
    shellQuoteValue,
} from './envDefaultFile';
import type { EnvVarDefinition } from './types';

const CONF_PARAMS: Record<string, EnvVarDefinition> = {
    COT_URL: {
        type: 'url',
        description: 'CoT destination URL',
        defaultValue: 'udp+wo://239.2.3.1:6969',
        required: true,
    },
    DEBUG: {
        type: 'boolean',
        description: 'Enable debug logging',
        defaultValue: '',
    },
    CALLSIGN: {
        type: 'string',
        description: 'Station callsign',
        defaultValue: '',
        requiresQuoting: true,
    },
};

const KNOWN = new Set(Object.keys(CONF_PARAMS));

describe('parseEnvDefault', () => {
    it('preserves comments, blanks, and unknown assignments', () => {
        const src = '# banner\n\nUNKNOWN_KEEP=val\n\n# end\n';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values.UNKNOWN_KEEP).toBeUndefined();
        const form = mergeFormValues(defaultFormFromConf(CONF_PARAMS), values);
        const out = serializeEnvDefault(lines, form, CONF_PARAMS);
        expect(out).toContain('# banner');
        expect(out).toContain('UNKNOWN_KEEP=val');
        expect(out).toContain('# end');
    });

    it('parses export-prefixed known variables', () => {
        const src = 'export COT_URL=tls://host:1234\n';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values.COT_URL).toBe('tls://host:1234');
        expect(lines.some(l => l.kind === 'known' && l.exportVar)).toBe(true);
    });
});

describe('serializeEnvDefault', () => {
    it('updates known keys in place', () => {
        const src = '# c\nCOT_URL=udp+wo://old:1\n';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        const form = mergeFormValues(defaultFormFromConf(CONF_PARAMS), values);
        form.COT_URL = 'udp+wo://new:2';
        const out = serializeEnvDefault(lines, form, CONF_PARAMS);
        expect(out).toContain('# c');
        expect(out).toMatch(/COT_URL=.*udp\+wo:\/\/new:2/);
        expect(out).not.toContain('old:1');
    });

    it('appends missing keys under a generic comment by default', () => {
        const { lines } = parseEnvDefault('', KNOWN);
        const form = defaultFormFromConf(CONF_PARAMS);
        const out = serializeEnvDefault(lines, form, CONF_PARAMS);
        expect(out).toContain('# Added by Cockpit');
        expect(out).toMatch(/COT_URL=/);
    });

    it('uses the caller-supplied added-by comment', () => {
        const { lines } = parseEnvDefault('', KNOWN);
        const form = defaultFormFromConf(CONF_PARAMS);
        const out = serializeEnvDefault(lines, form, CONF_PARAMS, '# Added by Cockpit AISCOT');
        expect(out).toContain('# Added by Cockpit AISCOT');
    });
});

describe('shellQuoteValue', () => {
    it('quotes values with spaces', () => {
        const q = shellQuoteValue('a b', CONF_PARAMS.COT_URL);
        expect(q.startsWith('"')).toBe(true);
        expect(q.endsWith('"')).toBe(true);
    });
});

describe('parseEnvDefault value forms', () => {
    it('strips single quotes verbatim, without unescaping', () => {
        const { values } = parseEnvDefault("CALLSIGN='a \\\"b\\\" $c'\n", KNOWN);
        expect(values.CALLSIGN).toBe('a \\"b\\" $c');
    });

    it('unescapes double-quoted \\" and \\\\', () => {
        const { values } = parseEnvDefault('CALLSIGN="say \\"hi\\" c:\\\\x"\n', KNOWN);
        expect(values.CALLSIGN).toBe('say "hi" c:\\x');
    });

    it.each(['CALLSIGN="\n', 'OTHER="start\nDEBUG=yes\n"', 'DEBUG="x"junk', 'DEBUG=x\\',
        'not an assignment\\', 'OTHER=\0', 'DEBUG=a\rb'])('blocks ambiguous input: %j', text => {
        expect(() => parseEnvDefault('# header\n' + text, KNOWN)).toThrow(/Line 2:/);
    });

    it('keeps an unquoted value as-is', () => {
        const { values } = parseEnvDefault('DEBUG=1\n', KNOWN);
        expect(values.DEBUG).toBe('1');
    });

    it('records export on known keys, keeps export on unknown lines verbatim', () => {
        const src = 'export   DEBUG=1\nexport OTHER=2\nCOT_URL=x\n';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values.DEBUG).toBe('1');
        expect(lines[0]).toMatchObject({ kind: 'known', key: 'DEBUG', exportVar: true });
        expect(lines[1]).toEqual({ kind: 'unknown', text: 'export OTHER=2' });
        expect(lines[2]).toMatchObject({ kind: 'known', key: 'COT_URL', exportVar: false });
    });

    it('keeps invalid lines as raw text', () => {
        const src = 'not an assignment\n-BAD=1\n=nokey\n   # indented comment';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values).toEqual({});
        expect(lines).toEqual([
            { kind: 'raw', text: 'not an assignment' },
            { kind: 'raw', text: '-BAD=1' },
            { kind: 'raw', text: '=nokey' },
            { kind: 'raw', text: '   # indented comment' },
        ]);
    });
});

describe('serializeEnvDefault details', () => {
    it('re-emits the export prefix for known keys', () => {
        const { lines, values } = parseEnvDefault('export DEBUG=1', KNOWN);
        const out = serializeEnvDefault(lines, { ...values, COT_URL: 'x' }, CONF_PARAMS);
        expect(out.split('\n')[0]).toBe('export DEBUG=1');
    });

    it('does not confuse an omitted field with an explicit clear', () => {
        const { lines } = parseEnvDefault('DEBUG=1', KNOWN);
        const out = serializeEnvDefault(lines, {}, { DEBUG: CONF_PARAMS.DEBUG });
        expect(out).toBe('DEBUG=1');
        expect(serializeEnvDefault(lines, { DEBUG: '' }, { DEBUG: CONF_PARAMS.DEBUG })).toBe('DEBUG=""');
    });

    it('appends only required or non-default values', () => {
        const { lines } = parseEnvDefault('# head', KNOWN);
        const out = serializeEnvDefault(
            lines,
            { COT_URL: 'udp+wo://239.2.3.1:6969', DEBUG: '', CALLSIGN: '' },
            CONF_PARAMS
        );
        expect(out).toBe('# head\n\n# Added by Cockpit\nCOT_URL=udp+wo://239.2.3.1:6969');
    });

    it('appends a key with no definition only when non-empty', () => {
        const params = { X: undefined as unknown as EnvVarDefinition, Y: undefined as unknown as EnvVarDefinition };
        const out = serializeEnvDefault([], { X: 'v', Y: '' }, params);
        expect(out).toBe('# Added by Cockpit\nX=v');
    });

    it('treats a missing defaultValue as empty', () => {
        const def = { type: 'string', description: '' } as unknown as EnvVarDefinition;
        expect(serializeEnvDefault([], {}, { A: def })).toBe('');
        expect(serializeEnvDefault([], { A: '' }, { A: def })).toBe('');
        expect(serializeEnvDefault([], { A: 'z' }, { A: def })).toBe('# Added by Cockpit\nA=z');
    });

    it('does not add a blank separator after an existing blank line', () => {
        const { lines } = parseEnvDefault('# head\n', KNOWN);
        const out = serializeEnvDefault(lines, { COT_URL: 'u' }, { COT_URL: CONF_PARAMS.COT_URL });
        expect(out).toBe('# head\n\n# Added by Cockpit\nCOT_URL=u\n');
    });
});

describe('shellQuoteValue cases', () => {
    it.each([
        ['plain', undefined, 'plain'],
        ['udp+wo://1.2.3.4:6969', undefined, 'udp+wo://1.2.3.4:6969'],
        ['', undefined, '""'],
        ['a"b', undefined, '"a\\"b"'],
        ['a\\b', undefined, '"a\\\\b"'],
        ['$HOME', undefined, '"\\$HOME"'],
        ['a`b', undefined, '"a\\`b"'],
        ["it's", undefined, '"it\'s"'],
        ['semi;colon', undefined, '"semi;colon"'],
        ['forced', CONF_PARAMS.CALLSIGN, '"forced"'],
    ])('quotes %j', (value, def, expected) => {
        expect(shellQuoteValue(value, def)).toBe(expected);
    });
});

describe('quote round trip', () => {
    // systemd EnvironmentFile double-quote rules unescape \" \\ \$ and \`;
    // parse(serialize(v)) must be the identity or every save adds backslashes.
    it.each([
        'plain',
        '',
        'a b',
        'a$b',
        '$HOME',
        'a`b',
        'a\\$b',
        'a\\`b',
        'a\\"b',
        'a"b',
        'C:\\path\\',
        '\\\\',
        '\\',
        '"',
        "it's",
        'tab\there',
        '\\$\\`\\"\\\\',
    ])('round-trips %j', (value) => {
        const keys = new Set(['CALLSIGN']);
        const params = { CALLSIGN: CONF_PARAMS.CALLSIGN };
        const { lines } = parseEnvDefault('CALLSIGN=x', keys);
        const once = serializeEnvDefault(lines, { CALLSIGN: value }, params);
        const parsed = parseEnvDefault(once, keys);
        expect(parsed.values.CALLSIGN).toBe(value);
        const twice = serializeEnvDefault(parsed.lines, parsed.values, params);
        expect(twice).toBe(once);
    });

    it('decodes systemd escapes inside double quotes in one pass', () => {
        const { values } = parseEnvDefault('CALLSIGN="\\$x \\`y\\` \\\\$z"', KNOWN);
        expect(values.CALLSIGN).toBe('$x `y` \\$z');
    });
});

describe('lossless editing', () => {
    it('updates only the effective assignment and preserves mixed line endings and formatting', () => {
        const src = "# header\r\nDEBUG=old\nOTHER=untouched\r\n  export\tDEBUG = 'on'  ; note\r\nCOT_URL=\nCALLSIGN=\"\"";
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values).toEqual({ DEBUG: 'on', COT_URL: '', CALLSIGN: '' });
        expect(serializeEnvDefault(lines, values, CONF_PARAMS)).toBe(src);
        expect(serializeEnvDefault(lines, { DEBUG: 'off' }, CONF_PARAMS)).toBe(src.replace("'on'", "'off'"));
        expect(serializeEnvDefault(lines, { DEBUG: "it's" }, CONF_PARAMS)).toBe(src.replace("'on'", '"it\'s"'));
    });

    it('preserves inline comments and distinguishes escaped whitespace and literal hashes', () => {
        const src = 'DEBUG= # note\nCOT_URL=#tag\nCALLSIGN="a\\q"  # keep';
        const { lines, values } = parseEnvDefault(src, KNOWN);
        expect(values).toEqual({ DEBUG: '', COT_URL: '#tag', CALLSIGN: 'a\\q' });
        expect(serializeEnvDefault(lines, { DEBUG: 'yes', CALLSIGN: 'ok' }, CONF_PARAMS))
                .toBe('DEBUG= yes # note\nCOT_URL=#tag\nCALLSIGN="ok"  # keep');
        expect(parseEnvDefault('DEBUG=one\\ two\\   # ok', KNOWN).values.DEBUG).toBe('one two ');
        expect(parseEnvDefault('DEBUG=a b ; note', KNOWN).values.DEBUG).toBe('a b');
    });

    it('keeps blank CRLF separators and required defaults, including when omitted from a partial form', () => {
        const { lines } = parseEnvDefault('# hi\r\n\r\n', KNOWN);
        expect(serializeEnvDefault(lines, {}, CONF_PARAMS))
                .toBe('# hi\r\n\r\n# Added by Cockpit\r\nCOT_URL=udp+wo://239.2.3.1:6969\r\n');
    });

    it.each(['\r', '\n', '\0'])('rejects unsafe values and headers containing %j', delimiter => {
        const { lines } = parseEnvDefault("DEBUG='x'", KNOWN);
        expect(() => serializeEnvDefault(lines, { DEBUG: delimiter }, CONF_PARAMS)).toThrow(/Line breaks/);
        expect(() => serializeEnvDefault([], { DEBUG: delimiter }, CONF_PARAMS)).toThrow(/Line breaks/);
        expect(() => serializeEnvDefault([], {}, CONF_PARAMS, delimiter)).toThrow(/Line breaks/);
    });

    it('validates new keys and accepts legacy line objects', () => {
        expect(() => serializeEnvDefault([], {}, { 'BAD KEY': CONF_PARAMS.COT_URL })).toThrow(/Invalid/);
        expect(serializeEnvDefault([
            { kind: 'known', key: 'DEBUG', exportVar: true },
            { kind: 'known', key: 'COT_URL', exportVar: false },
        ], { DEBUG: '1', COT_URL: 'x' }, CONF_PARAMS)).toBe('export DEBUG=1\nCOT_URL=x');
    });

    it('redacts secrets in duplicates, comments, unknown variables and additions without changing saved values', () => {
        const params = { PIN: { ...CONF_PARAMS.DEBUG, secret: true }, PASSWORD: CONF_PARAMS.DEBUG };
        const src = 'PASSWORD=first\r\nexport PASSWORD = "second"\n# PASSCODE=third\nDEBUG=ok # client_secret=fourth\nX=ok';
        const { lines } = parseEnvDefault(src, new Set(Object.keys(params)));
        const form = { PASSWORD: 'fifth', PIN: 'sixth' };
        const preview = previewEnvDefault(lines, form, params);
        expect(preview.match(/\[redacted\]/g)).toHaveLength(5);
        expect(preview).not.toMatch(/first|second|third|fourth|fifth|sixth/);
        expect(preview).toContain('X=ok');
        expect(serializeEnvDefault(lines, form, params)).toContain('PASSWORD = "fifth"');
    });
});
