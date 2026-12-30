// @vitest-environment jsdom
/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import cockpit from 'cockpit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TlsUploadCard } from './tlsCard';

const spawn = vi.mocked(cockpit.spawn);
const file = vi.mocked(cockpit.file);

const input = vi.fn();

const TLS_DIR = '/etc/aiscot/tls';

function renderCard(extra: Partial<React.ComponentProps<typeof TlsUploadCard>> = {}) {
    const onToast = vi.fn();
    const onInstalledPaths = vi.fn();
    const utils = render(
        <TlsUploadCard
            tlsDir={TLS_DIR}
            keyUser="aiscot"
            testIdPrefix="aiscot"
            onToast={onToast}
            onInstalledPaths={onInstalledPaths}
            {...extra}
        />
    );
    return { ...utils, onToast, onInstalledPaths };
}

function expand() {
    fireEvent.click(screen.getByRole('button', { name: 'Expand TLS upload' }));
}

function form(container: HTMLElement): HTMLFormElement {
    const f = container.querySelector('form');
    if (!f) throw new Error('form not rendered');
    return f;
}

function choose(container: HTMLElement, name: 'tls-cert' | 'tls-key' | 'tls-ca', body: string) {
    const input = container.querySelector(`input[name="${name}"]`) as HTMLInputElement;
    Object.defineProperty(input, 'files', {
        configurable: true,
        value: [new File([body], `${name}.pem`, { type: 'text/plain' })],
    });
}

function pem(label: string, data = 'AQID') {
    return '-----BEGIN ' + label + '-----\n' + data + '\n-----END ' + label + '-----\n';
}

const cert = pem('CERTIFICATE');
const key = pem('PRIVATE KEY');

beforeEach(() => {
    spawn.mockReset();
    input.mockReset().mockResolvedValue('');
    spawn.mockReturnValue(Object.assign(Promise.resolve(''), { input }));
    file.mockReset();
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('TlsUploadCard layout', () => {
    it('starts collapsed and toggles open and closed', () => {
        const { container } = renderCard();
        expect(container.querySelector('form')).toBeNull();
        const toggle = screen.getByRole('button', { name: 'Expand TLS upload' });
        expect(toggle.id).toBe('aiscot-tls-expand');
        fireEvent.click(toggle);
        expect(container.querySelector('form')).not.toBeNull();
        const collapse = screen.getByRole('button', { name: 'Collapse TLS upload' });
        fireEvent.click(collapse);
        expect(container.querySelector('form')).toBeNull();
        expect(screen.getByText('TLS certificates')).toBeTruthy();
    });

    it('uses the default className and test id', () => {
        renderCard();
        const card = screen.getByTestId('aiscot-tls-card');
        expect(card.classList.contains('aiscot-expandable-card')).toBe(true);
    });

    it('accepts a className override', () => {
        renderCard({ className: 'custom-card' });
        const card = screen.getByTestId('aiscot-tls-card');
        expect(card.classList.contains('custom-card')).toBe(true);
        expect(card.classList.contains('aiscot-expandable-card')).toBe(false);
    });

    it('shows the TLS directory and the default intro', () => {
        renderCard();
        expand();
        expect(screen.getByText(TLS_DIR).tagName).toBe('CODE');
        expect(screen.getByText(/Paths are applied to PyTAK TLS settings below\./)).toBeTruthy();
    });

    it('accepts an intro override', () => {
        renderCard({ intro: <em>Custom intro.</em> });
        expand();
        expect(screen.getByText('Custom intro.').tagName).toBe('EM');
        expect(screen.queryByText(/Paths are applied/)).toBeNull();
    });
});

describe('TlsUploadCard install', () => {
    it('warns when no file is chosen and does nothing else', async () => {
        const { container, onToast, onInstalledPaths } = renderCard();
        expand();
        fireEvent.submit(form(container));
        expect(onToast).toHaveBeenCalledWith({ variant: 'warning', title: 'Choose at least one file to upload.' });
        expect(spawn).not.toHaveBeenCalled();
        expect(onInstalledPaths).not.toHaveBeenCalled();
    });

    it.each([
        ['tls-cert', 'client.crt', 'cert'],
        ['tls-key', 'client.key', 'key'],
        ['tls-ca', 'ca.crt', 'ca'],
    ] as const)('installs only %s as %s', async (input, name, key) => {
        const { container, onToast, onInstalledPaths } = renderCard();
        expand();
        choose(container, input, key === 'key' ? pem('RSA PRIVATE KEY') : cert);
        fireEvent.submit(form(container));
        await waitFor(() => expect(onInstalledPaths).toHaveBeenCalledOnce());
        expect(onInstalledPaths).toHaveBeenCalledWith({ [key]: `${TLS_DIR}/${name}` });
        expect(file).not.toHaveBeenCalled();
        expect(spawn).toHaveBeenCalledOnce();
        expect(onToast).toHaveBeenCalledWith({ variant: 'success', title: `TLS files installed under ${TLS_DIR}.` });
    });

    it('passes the whole selection and password through stdin once and resets on success', async () => {
        const reset = vi.spyOn(HTMLFormElement.prototype, 'reset');
        const { container, onInstalledPaths } = renderCard({ keyPassword: 'test-password' });
        expand();
        const encrypted = pem('ENCRYPTED PRIVATE KEY');
        choose(container, 'tls-cert', cert.replace(/\n/g, '\r\n'));
        choose(container, 'tls-key', encrypted);
        choose(container, 'tls-ca', cert + cert);
        fireEvent.submit(form(container));
        await waitFor(() => expect(onInstalledPaths).toHaveBeenCalledOnce());
        expect(onInstalledPaths).toHaveBeenCalledWith({
            cert: TLS_DIR + '/client.crt', key: TLS_DIR + '/client.key', ca: TLS_DIR + '/ca.crt',
        });
        expect(spawn).toHaveBeenCalledExactlyOnceWith(
            ['/usr/bin/python3', '-I', '-c', expect.stringContaining('load_cert_chain'), TLS_DIR, 'aiscot'],
            { superuser: 'require', err: 'message' }
        );
        expect(JSON.stringify(spawn.mock.calls)).not.toMatch(/test-password|AQID/);
        expect(JSON.parse(input.mock.calls[0][0])).toEqual({
            cert, key: encrypted, ca: cert + cert, password: 'test-password',
        });
        expect(reset).toHaveBeenCalledOnce();
        reset.mockRestore();
    });

    it('keeps controls busy until the installer finishes and omits unrelated secrets', async () => {
        let release!: () => void;
        input.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }));
        const { container, onToast } = renderCard({ keyPassword: 'unused' });
        expand();
        choose(container, 'tls-ca', cert);
        fireEvent.submit(form(container));
        await waitFor(() => expect(input).toHaveBeenCalledOnce());
        expect(JSON.parse(input.mock.calls[0][0])).toEqual({ ca: cert });
        expect((screen.getByRole('button', { name: 'Installing…' }) as HTMLButtonElement).disabled).toBe(true);
        expect(onToast).not.toHaveBeenCalled();
        await act(async () => { release() });
        expect(onToast).toHaveBeenCalledOnce();
        expect((screen.getByRole('button', { name: 'Install TLS files' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it.each([new Error('mismatch'), 'disk full'])('does not report paths on installer failure: %s', async error => {
        input.mockRejectedValueOnce(error);
        const { container, onToast, onInstalledPaths } = renderCard();
        expand();
        choose(container, 'tls-key', key);
        fireEvent.submit(form(container));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({
            variant: 'danger', title: 'TLS install failed: ' + (error instanceof Error ? error.message : error),
        }));
        expect(onInstalledPaths).not.toHaveBeenCalled();
        expect((screen.getByRole('button', { name: 'Install TLS files' }) as HTMLButtonElement).disabled).toBe(false);
    });

    it.each([
        ['empty', 'tls-ca', ''],
        ['oversized', 'tls-ca', 'x'.repeat(1024 * 1024 + 1)],
        ['non-ASCII', 'tls-key', key + 'é'],
        ['UTF-8 BOM', 'tls-key', '\uFEFF' + key],
        ['binary', 'tls-key', key + '\0'],
        ['whitespace', 'tls-ca', '   \n'],
        ['trailing junk', 'tls-ca', cert + 'oops'],
        ['wrong role', 'tls-key', cert],
        ['mixed bundle', 'tls-ca', cert + key],
        ['multiple keys', 'tls-key', key + key],
        ['mismatched footer', 'tls-key', key.replace('END PRIVATE', 'END PUBLIC')],
        ['invalid base64', 'tls-ca', pem('CERTIFICATE', '!!!!')],
        ['truncated base64', 'tls-ca', pem('CERTIFICATE', 'AAA')],
        ['non-canonical padding', 'tls-ca', pem('CERTIFICATE', 'AB==')],
    ] as const)('rejects %s before privilege elevation, even with a valid first file', async (_reason, name, body) => {
        const { container, onToast, onInstalledPaths } = renderCard();
        expand();
        choose(container, 'tls-cert', cert);
        choose(container, name, body);
        fireEvent.submit(form(container));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'danger' })));
        expect(spawn).not.toHaveBeenCalled();
        expect(file).not.toHaveBeenCalled();
        expect(onInstalledPaths).not.toHaveBeenCalled();
    });

    it('does not elevate after a file read failure', async () => {
        class FailingReader {
            onerror!: () => void;
            readAsText() { this.onerror() }
        }
        vi.stubGlobal('FileReader', FailingReader);
        const { container, onToast } = renderCard();
        expand();
        choose(container, 'tls-cert', cert);
        fireEvent.submit(form(container));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({
            variant: 'danger', title: 'TLS install failed: Cannot read file.',
        }));
        expect(spawn).not.toHaveBeenCalled();
    });
});
