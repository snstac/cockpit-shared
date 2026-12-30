import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { installScript } from '../src/tlsInstaller';

it('checks key matching, private staging and rollback using temporary credentials', () => {
    const result = spawnSync('python3', ['-I', 'test/test_install_tls.py'], { input: installScript, encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toMatch(/Ran [1-9]\d* tests/);
    expect(result.stderr).not.toContain('skipped');
}, 20000);
