import cockpit from 'cockpit';
import { describe, expect, it, vi } from 'vitest';
import { readEnvDefault, saveEnvDefault } from './envFileIO';

const params = { TEST: { type: 'string', description: '', defaultValue: '' } } as const;
const path = '/etc/default/test';

function setup(data: string | null, tag: string | null, error?: unknown) {
    const remove = vi.fn();
    const close = vi.fn();
    const replace = vi.fn().mockResolvedValue('next');
    const watch = vi.fn((callback: (data: string | null, tag: string | null, error: unknown) => void) => {
        callback(data, tag, error);
        return { remove };
    });
    vi.mocked(cockpit.file).mockReturnValue({ watch, close, replace });
    return { remove, close, replace, watch };
}

describe('Cockpit env snapshots', () => {
    it('saves against the exact revision and returns the new baseline for subsequent edits', async () => {
        const { remove, close, replace } = setup('TEST="one"\r\n', 'original');
        const snapshot = await readEnvDefault(path, params);
        expect(remove).toHaveBeenCalledOnce();
        const next = await saveEnvDefault(snapshot, { TEST: 'two' });
        expect(replace).toHaveBeenCalledWith('TEST="two"\r\n', 'original');
        expect(next.values.TEST).toBe('two');
        await saveEnvDefault(next, { TEST: 'three' });
        expect(replace).toHaveBeenLastCalledWith('TEST="three"\r\n', 'next');
        expect(close).toHaveBeenCalledTimes(3);
    });

    it('uses the missing-file tag for create and never retries stale writes', async () => {
        const { replace, close } = setup(null, '-');
        const snapshot = await readEnvDefault(path, params);
        const conflict = { problem: 'change-conflict' };
        replace.mockRejectedValueOnce(conflict);
        await expect(saveEnvDefault(snapshot, { TEST: 'new' })).rejects.toBe(conflict);
        expect(replace).toHaveBeenCalledExactlyOnceWith('# Added by Cockpit\nTEST=new', '-');
        await expect(saveEnvDefault({ ...snapshot, tag: '' }, {})).rejects.toThrow(/Reload/);
        expect(close).toHaveBeenCalledTimes(2);
    });

    it.each([
        [null, 'tag'], ['TEST=x', '-'], ['', null], ['TEST="unfinished', 'tag'], [null, null, new Error('denied')],
    ] as const)('does not provide a writable snapshot on failed read: %s, %s', async (data, tag, error?: Error) => {
        const { remove, close, replace } = setup(data, tag, error);
        await expect(readEnvDefault(path, params)).rejects.toThrow();
        expect(remove).toHaveBeenCalledOnce();
        expect(close).toHaveBeenCalledOnce();
        expect(replace).not.toHaveBeenCalled();
    });

    it('releases the file if watch setup fails', async () => {
        const { watch, close } = setup('', 'tag');
        watch.mockImplementation(() => { throw new Error('failed') });
        await expect(readEnvDefault(path, params)).rejects.toThrow('failed');
        expect(close).toHaveBeenCalledOnce();
    });
});
