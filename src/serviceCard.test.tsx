// @vitest-environment jsdom
/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import cockpit from 'cockpit';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ServiceManagementCard } from './serviceCard';

type Props = Record<string, unknown>;

const dbus = vi.mocked(cockpit.dbus);
const spawn = vi.mocked(cockpit.spawn);

let close: ReturnType<typeof vi.fn>;
let call: ReturnType<typeof vi.fn>;

/** Every D-Bus GetAll answers from `props`; `fail` makes every call reject. */
function serveProps(props: Props, { fail = false } = {}) {
    close = vi.fn();
    call = vi.fn(async () => {
        if (fail) throw new Error('Access denied');
        return [Object.fromEntries(Object.entries(props).map(([k, v]) => [k, { v }]))];
    });
    dbus.mockImplementation(() => ({ call, close } as unknown as ReturnType<typeof cockpit.dbus>));
}

const RUNNING: Props = {
    ActiveState: 'active',
    SubState: 'running',
    LoadState: 'loaded',
    UnitFileState: 'enabled',
    Description: 'AIS to Cursor on Target gateway',
    Documentation: ['https://example.com/aiscot', 'man:aiscot(1)'],
};

function renderCard(serviceName = 'aiscot') {
    const onToast = vi.fn();
    const utils = render(<ServiceManagementCard serviceName={serviceName} onToast={onToast} />);
    return { ...utils, onToast };
}

function dot(container: HTMLElement): HTMLElement | null {
    return container.querySelector('span[style*="border-radius"]');
}

function button(name: string): HTMLButtonElement {
    return screen.getByRole('button', { name }) as HTMLButtonElement;
}

beforeEach(() => {
    dbus.mockReset();
    spawn.mockReset();
});

afterEach(() => {
    cleanup();
    vi.useRealTimers();
});

describe('ServiceManagementCard status', () => {
    it('reads unit properties over D-Bus as superuser try and closes each client', async () => {
        serveProps(RUNNING);
        renderCard();
        await screen.findByText('Active');
        expect(dbus).toHaveBeenCalledWith('org.freedesktop.systemd1', { superuser: 'try' });
        expect(call).toHaveBeenCalledWith(
            '/org/freedesktop/systemd1/unit/aiscot_2eservice',
            'org.freedesktop.DBus.Properties',
            'GetAll',
            ['org.freedesktop.systemd1.Unit'], { timeout: 10000 }
        );
        // ActiveState, SubState, LoadState, UnitFileState, Description, Documentation
        expect(call).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);
    });

    it('shows an active unit in green with sub, load and enabled state', async () => {
        serveProps(RUNNING);
        const { container } = renderCard();
        await screen.findByText('Active');
        expect(screen.getByText(/\(Running\)/)).toBeTruthy();
        expect(screen.getByText(/Load: loaded/)).toBeTruthy();
        expect(screen.getByText(/Enabled: enabled/)).toBeTruthy();
        expect(dot(container)?.style.background).toBe('green');
        expect(screen.getByTestId('aiscot-service-card')).toBeTruthy();
    });

    it.each([
        ['inactive', 'Inactive', 'red'],
        ['failed', 'Failed', 'darkred'],
        ['activating', 'Activating', 'gray'],
    ])('colours %s as %s/%s', async (state, label, colour) => {
        serveProps({ ...RUNNING, ActiveState: state, SubState: '' });
        const { container } = renderCard();
        await screen.findByText(label);
        expect(dot(container)?.style.background).toBe(colour);
        expect(screen.queryByText(/\(/)).toBeNull();
    });

    it('shows unknown in gray before the first read and when properties are absent', async () => {
        serveProps({});
        const { container } = renderCard();
        expect(screen.getByText('Unknown')).toBeTruthy();
        expect(dot(container)?.style.background).toBe('gray');
        expect(screen.getByText(/Load: —/)).toBeTruthy();
        await waitFor(() => expect(close).toHaveBeenCalledOnce());
        expect(button('Start').disabled).toBe(true);
        expect(screen.getByText('Unknown')).toBeTruthy();
        expect(dot(container)?.style.background).toBe('gray');
    });

    it('warns and disables controls when the unit is not installed', async () => {
        serveProps({ ...RUNNING, ActiveState: 'inactive', LoadState: 'not-found' });
        renderCard('ghost');
        await screen.findByText('Service unit is not installed');
        expect(screen.getByText(/systemd has no ghost\.service/)).toBeTruthy();
        for (const name of ['Start', 'Stop', 'Restart', 'Enable', 'Disable'])
            expect(button(name).disabled).toBe(true);
    });

    it('shows a D-Bus error, hides the status line and disables controls', async () => {
        serveProps({}, { fail: true });
        const { container } = renderCard();
        await screen.findByText(/Could not read service status from systemd/);
        expect(dot(container)).toBeNull();
        expect(screen.queryByText('Service unit is not installed')).toBeNull();
        for (const name of ['Start', 'Stop', 'Restart', 'Enable', 'Disable'])
            expect(button(name).disabled).toBe(true);
        // Description and docs fall back.
        expect(screen.getByText('No description available for this service.')).toBeTruthy();
        expect(screen.getByText('Online Documentation').getAttribute('href'))
                .toBe('https://www.google.com/search?q=aiscot%20documentation');
    });

    it('polls every four seconds and clears the poll on unmount', async () => {
        vi.useFakeTimers();
        serveProps(RUNNING);
        const { unmount } = renderCard();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(call).toHaveBeenCalledTimes(1);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(call).toHaveBeenCalledTimes(2);
        unmount();
        await vi.advanceTimersByTimeAsync(8000);
        expect(call).toHaveBeenCalledTimes(2);
    });

    it('recovers from an error on the next successful poll', async () => {
        vi.useFakeTimers();
        serveProps({}, { fail: true });
        renderCard();
        await act(async () => {
            await vi.advanceTimersByTimeAsync(0);
        });
        expect(screen.getByText(/Could not read service status/)).toBeTruthy();
        serveProps(RUNNING);
        await act(async () => {
            await vi.advanceTimersByTimeAsync(4000);
        });
        expect(screen.queryByText(/Could not read service status/)).toBeNull();
        expect(screen.getByText('Active')).toBeTruthy();
    });

    it.each([true, false])('skips overlapping polls and closes pending work on unmount (reject: %s)', async fail => {
        vi.useFakeTimers();
        serveProps(RUNNING);
        let release!: () => void;
        const gate = new Promise<void>(resolve => { release = resolve });
        call.mockImplementationOnce(async () => {
            await gate;
            if (fail) throw new Error('late failure');
            return [{}];
        });
        const { unmount } = renderCard();
        expect(button('Start').disabled).toBe(true);
        await act(async () => { await vi.advanceTimersByTimeAsync(8000) });
        expect(call).toHaveBeenCalledOnce();
        expect(close).not.toHaveBeenCalled();
        unmount();
        expect(close).toHaveBeenCalledOnce();
        await act(async () => { release() });
        expect(close).toHaveBeenCalledOnce();
    });

    it('closes a malformed reply and disables controls', async () => {
        serveProps(RUNNING);
        call.mockResolvedValueOnce([]);
        renderCard();
        await screen.findByText(/Could not read service status/);
        expect(close).toHaveBeenCalledOnce();
        expect(button('Restart').disabled).toBe(true);
    });
});

describe('ServiceManagementCard description and docs', () => {
    it('shows the unit Description', async () => {
        serveProps(RUNNING);
        renderCard();
        expect(await screen.findByText('AIS to Cursor on Target gateway')).toBeTruthy();
    });

    it('falls back when Description is not a string or empty', async () => {
        serveProps({ ...RUNNING, Description: 42 });
        renderCard();
        await screen.findByText('Active');
        expect(screen.getByText('No description available for this service.')).toBeTruthy();
    });

    it('links the first Documentation entry from an array', async () => {
        serveProps(RUNNING);
        renderCard();
        await waitFor(() =>
            expect(screen.getByText('Online Documentation').getAttribute('href'))
                    .toBe('https://example.com/aiscot'));
        const link = screen.getByText('Online Documentation');
        expect(link.getAttribute('target')).toBe('_blank');
        expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    });

    it('links a string Documentation property', async () => {
        serveProps({ ...RUNNING, Documentation: 'https://docs.example/x' });
        renderCard();
        await waitFor(() =>
            expect(screen.getByText('Online Documentation').getAttribute('href'))
                    .toBe('https://docs.example/x'));
    });

    it.each([
        ['a non-web URL', ['javascript:alert(1)']],
        ['an empty array', []],
        ['an empty string', ''],
        ['a non-string', 7],
    ])('falls back to a search link for %s', async (_label, doc) => {
        serveProps({ ...RUNNING, Documentation: doc });
        renderCard('my svc');
        await screen.findByText('Active');
        expect(screen.getByText('Online Documentation').getAttribute('href'))
                .toBe('https://www.google.com/search?q=my%20svc%20documentation');
    });
});

describe('ServiceManagementCard controls', () => {
    it.each([
        ['Start', 'start'],
        ['Stop', 'stop'],
        ['Restart', 'restart'],
        ['Enable', 'enable'],
        ['Disable', 'disable'],
    ])('%s runs systemctl %s and toasts success', async (label, action) => {
        serveProps(RUNNING);
        spawn.mockResolvedValue('');
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button(label));
        await waitFor(() => expect(onToast).toHaveBeenCalledOnce());
        expect(spawn).toHaveBeenCalledWith(
            ['systemctl', action, 'aiscot.service'],
            { superuser: 'try', err: 'message' }
        );
        expect(onToast).toHaveBeenCalledWith({ variant: 'success', title: `Completed: ${label}` });
    });

    it('toasts the error message on failure', async () => {
        serveProps(RUNNING);
        spawn.mockRejectedValue(new Error('Job failed'));
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Restart'));
        await waitFor(() => expect(onToast).toHaveBeenCalledOnce());
        expect(onToast).toHaveBeenCalledWith({ variant: 'danger', title: 'Failed: Restart: Job failed' });
    });

    it('toasts a non-Error rejection as a string', async () => {
        serveProps(RUNNING);
        spawn.mockRejectedValue('weird');
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Stop'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({ variant: 'danger', title: 'Failed: Stop: weird' }));
    });

    it('omits the detail when the rejection is empty', async () => {
        serveProps(RUNNING);
        spawn.mockRejectedValue('');
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Stop'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({ variant: 'danger', title: 'Failed: Stop' }));
    });

    it.each([
        'Unit aiscot.service failed: exit status 4',
        'Process exited with code 4',
        'systemctl: code 4',
    ])('explains a missing unit for %j', async (message) => {
        serveProps(RUNNING);
        spawn.mockRejectedValue(new Error(message));
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Start'));
        await waitFor(() => expect(onToast).toHaveBeenCalledOnce());
        expect(onToast).toHaveBeenCalledWith({
            variant: 'danger',
            title: 'Failed: Start: Unit aiscot.service was not found. Install the package that provides this unit (or create the unit file), then refresh this page.',
        });
    });

    it.each(['exit status 42', 'Process exited with code 43'])('does not mistake %j for a missing unit', async (message) => {
        serveProps(RUNNING);
        spawn.mockRejectedValue(new Error(message));
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Start'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({
            variant: 'danger',
            title: `Failed: Start: ${message}`,
        }));
    });
});

/**
 * What cockpit.spawn() really rejects with: a cockpit.ProcessError, which is
 * not an Error subclass. With `err: 'message'` its message is systemctl's
 * stderr, so the "exited with code N" wording never appears.
 */
function processError(message: string, exitStatus: number | null) {
    return { problem: null, exit_status: exitStatus, exit_signal: null, message, toString() { return message } };
}

const NOT_FOUND = 'Failed: Start: Unit aiscot.service was not found. Install the package that provides this unit (or create the unit file), then refresh this page.';

describe('ServiceManagementCard controls with real cockpit ProcessErrors', () => {
    it.each([
        ['start on a missing unit (exit 5)', 'Failed to start aiscot.service: Unit aiscot.service not found.', 5],
        ['a missing unit reported with exit 4', 'Unit aiscot.service could not be found.', 4],
        ['enable on a missing unit file', 'Failed to enable unit: Unit file aiscot.service does not exist.', 1],
    ])('explains %s', async (_case, message, exitStatus) => {
        serveProps(RUNNING);
        spawn.mockRejectedValue(processError(message, exitStatus));
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Start'));
        await waitFor(() => expect(onToast).toHaveBeenCalledOnce());
        expect(onToast).toHaveBeenCalledWith({ variant: 'danger', title: NOT_FOUND });
    });

    it('passes other systemctl failures through unchanged', async () => {
        serveProps(RUNNING);
        const message = 'Job for aiscot.service failed because the control process exited with error code.';
        spawn.mockRejectedValue(processError(message, 1));
        const { onToast } = renderCard();
        await screen.findByText('Active');
        fireEvent.click(button('Start'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({
            variant: 'danger',
            title: `Failed: Start: ${message}`,
        }));
    });
});

describe('ServiceManagementCard D-Bus object path', () => {
    // systemd's bus_label_escape(): every byte outside [A-Za-z0-9] (and a
    // leading digit) becomes '_' plus two lowercase hex digits.
    it.each([
        ['aiscot', 'aiscot_2eservice'],
        ['dump1090-fa', 'dump1090_2dfa_2eservice'],
        ['getty@tty1', 'getty_40tty1_2eservice'],
        ['my_svc', 'my_5fsvc_2eservice'],
        ['a_be', 'a_5fbe_2eservice'],
        ['1090', '_31090_2eservice'],
        ['café', 'caf_c3_a9_2eservice'],
    ])('addresses %s as .../unit/%s', async (serviceName, label) => {
        serveProps(RUNNING);
        renderCard(serviceName);
        await screen.findByText('Active');
        const paths = new Set(call.mock.calls.map(c => c[0]));
        expect([...paths]).toEqual([`/org/freedesktop/systemd1/unit/${label}`]);
    });
});

describe('Save and restart', () => {
    function setup() {
        serveProps(RUNNING);
        const onSave = vi.fn().mockResolvedValue(undefined);
        const onToast = vi.fn();
        render(<ServiceManagementCard serviceName="aiscot" onToast={onToast} onSave={onSave} />);
        return { onSave, onToast };
    }

    it.each([
        [new Error('write failed'), 'Save failed. The service was not restarted.'],
        [{ problem: 'change-conflict' }, 'Configuration changed on disk. Reload before saving.'],
    ])('does not restart after a failed save: %s', async (error, title) => {
        const { onSave, onToast } = setup();
        onSave.mockRejectedValue(error);
        await screen.findByText('Active');
        fireEvent.click(button('Save and restart'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({ variant: 'danger', title }));
        expect(spawn).not.toHaveBeenCalled();
        expect(button('Restart').disabled).toBe(false);
    });

    it('distinguishes a saved change from restart failure and lets users retry just restart', async () => {
        const { onSave, onToast } = setup();
        spawn.mockRejectedValueOnce(new Error('Job failed')).mockResolvedValueOnce('');
        await screen.findByText('Active');
        fireEvent.click(button('Save and restart'));
        expect(button('Restart').disabled).toBe(true);
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({
            variant: 'danger', title: 'Configuration saved, but restart failed: Job failed',
        }));
        fireEvent.click(button('Restart'));
        await waitFor(() => expect(onToast).toHaveBeenLastCalledWith({ variant: 'success', title: 'Completed: Restart' }));
        expect(onSave).toHaveBeenCalledOnce();
        expect(onSave).toHaveBeenCalledBefore(spawn);
    });

    it('reports success only after both operations finish', async () => {
        const { onToast } = setup();
        spawn.mockResolvedValue('');
        await screen.findByText('Active');
        fireEvent.click(button('Save and restart'));
        await waitFor(() => expect(onToast).toHaveBeenCalledWith({ variant: 'success', title: 'Completed: Save and restart' }));
    });
});
