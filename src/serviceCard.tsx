/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import React, { useEffect, useState } from 'react';
import { Alert } from '@patternfly/react-core/dist/esm/components/Alert/index.js';
import { Card, CardBody, CardTitle } from '@patternfly/react-core/dist/esm/components/Card/index.js';
import { capitalize } from '@patternfly/react-core';
import cockpit from 'cockpit';

import { callAndClose } from './dbus';

const _ = cockpit.gettext;

/**
 * Escape a unit name into a D-Bus object path label the way systemd's
 * bus_label_escape() does: every byte outside [A-Za-z0-9], and a leading
 * digit, becomes '_' followed by two lowercase hex digits.
 */
function busLabelEscape(name: string): string {
    let out = '';
    const bytes = new TextEncoder().encode(name);
    bytes.forEach((byte, index) => {
        const ch = String.fromCharCode(byte);
        if (/[A-Za-z]/.test(ch) || (index > 0 && /[0-9]/.test(ch)))
            out += ch;
        else
            out += '_' + byte.toString(16).padStart(2, '0');
    });
    return out;
}

function unitPath(serviceName: string): string {
    return '/org/freedesktop/systemd1/unit/' + busLabelEscape(`${serviceName}.service`);
}

type UnitProperties = Record<string, { v: unknown }>;

function stringProperty(properties: UnitProperties, key: string) {
    const value = properties[key]?.v;
    return typeof value === 'string' ? value : '';
}

/**
 * Whether a failed `systemctl <action>` means the unit does not exist.
 *
 * cockpit.spawn() rejects with a cockpit.ProcessError (not an Error) whose
 * message, with `err: 'message'`, is systemctl's own stderr; the generic
 * "exited with code N" text only appears when stderr was empty. systemctl
 * exits 5 (start/stop/restart) or 4 (status-style queries) for an unknown
 * unit, and enable/disable exit 1 with "Unit file ... does not exist".
 */
function isMissingUnitError(e: unknown, detail: string): boolean {
    const exitStatus = (e as { exit_status?: unknown } | null)?.exit_status;
    if (exitStatus === 4 || exitStatus === 5)
        return true;
    return (
        /\b(?:code|exit status) 4\b/i.test(detail) ||
        /\bunit (?:file )?\S+ (?:not found|could not be found|does not exist)/i.test(detail)
    );
}

export type ToastMessage = { variant: 'success' | 'danger' | 'warning'; title: string };

type ServiceManagementCardProps = {
    serviceName: string;
    onToast: (t: ToastMessage) => void;
    /** Optional, separate Save and restart action. Reject to prevent restart. */
    onSave?: () => Promise<unknown>;
};

export function ServiceManagementCard({ serviceName, onToast, onSave }: ServiceManagementCardProps) {
    const [properties, setProperties] = useState<UnitProperties>({});
    const [error, setError] = useState(false);
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        let pending = false;
        async function fetchAll() {
            if (pending) return;
            pending = true;
            try {
                const [reply] = await callAndClose(
                    cockpit.dbus('org.freedesktop.systemd1', { superuser: 'try' }),
                    unitPath(serviceName), 'org.freedesktop.DBus.Properties',
                    'GetAll', ['org.freedesktop.systemd1.Unit'], signal
                );
                if (!signal.aborted) {
                    if (!reply || typeof reply !== 'object') throw new Error('Invalid systemd reply');
                    setProperties(reply as UnitProperties);
                    setError(false);
                }
            } catch {
                if (!signal.aborted) {
                    setProperties({});
                    setError(true);
                }
            } finally {
                pending = false;
            }
        }
        setProperties({});
        setError(false);
        fetchAll();
        const interval = setInterval(fetchAll, 4000);
        return () => {
            clearInterval(interval);
            controller.abort();
        };
    }, [serviceName]);

    const activeState = stringProperty(properties, 'ActiveState');
    const subState = stringProperty(properties, 'SubState');
    const loadState = stringProperty(properties, 'LoadState');
    const unitFileState = stringProperty(properties, 'UnitFileState');
    const description = stringProperty(properties, 'Description');
    const docs = properties.Documentation?.v;
    const doc = Array.isArray(docs) ? docs[0] : docs;
    const url = typeof doc === 'string' && /^https?:\/\//i.test(doc)
        ? doc
        : 'https://www.google.com/search?q=' + encodeURIComponent(serviceName + ' documentation');

    async function runCtl(action: string, label: string, save?: () => Promise<unknown>) {
        setBusy(true);
        if (save) {
            try {
                await save();
            } catch (e) {
                const conflict = (e as { problem?: string } | null)?.problem === 'change-conflict';
                onToast({
                    variant: 'danger',
                    title: conflict
                        ? _('Configuration changed on disk. Reload before saving.')
                        : _('Save failed. The service was not restarted.'),
                });
                setBusy(false);
                return;
            }
        }
        try {
            await cockpit.spawn(
                ['systemctl', action, `${serviceName}.service`],
                { superuser: 'try', err: 'message' }
            );
            onToast({ variant: 'success', title: _('Completed: {0}').replace('{0}', label) });
        } catch (e: unknown) {
            let detail = e instanceof Error ? e.message : String(e);
            if (isMissingUnitError(e, detail)) {
                detail = _(
                    'Unit {0}.service was not found. Install the package that provides this unit (or create the unit file), then refresh this page.'
                ).replace('{0}', serviceName);
            }
            onToast({
                variant: 'danger',
                title: (save ? _('Configuration saved, but restart failed') : _('Failed: {0}').replace('{0}', label)) +
                    (detail ? `: ${detail}` : ''),
            });
        } finally {
            setBusy(false);
        }
    }

    function stateColor(): string {
        if (!activeState) return 'gray';
        if (activeState === 'active') return 'green';
        if (activeState === 'inactive') return 'red';
        if (activeState === 'failed') return 'darkred';
        return 'gray';
    }

    const unitNotFound = loadState === 'not-found';
    const controlsDisabled = busy || loadState !== 'loaded' || !['active', 'failed', 'inactive'].includes(activeState);

    return (
        <Card data-testid={`${serviceName}-service-card`}>
            <CardTitle>
                <span>{description || _('No description available for this service.')}</span>
            </CardTitle>
            <CardBody>
                {error && <Alert variant="danger" title={_('Could not read service status from systemd (permission denied or no D-Bus). Service controls are disabled.')} />}

                {unitNotFound && !error && (
                    <Alert
                        variant="warning"
                        title={_('Service unit is not installed')}
                    >
                        {_(
                            'systemd has no {0}.service. Install the package that provides this unit (see documentation), run daemon-reload if you added a unit file, then refresh this page.'
                        ).replace('{0}', serviceName)}
                    </Alert>
                )}

                {!error && (
                    <CardTitle>
                        <span
                            style={{
                                display: 'inline-block',
                                width: 12,
                                height: 12,
                                borderRadius: '50%',
                                background: stateColor(),
                                marginRight: 8,
                                verticalAlign: 'middle',
                            }}
                        />
                        <strong>{capitalize(activeState || _('unknown'))}</strong>
                        {subState ? ` (${capitalize(subState)})` : ''}
                        <span style={{ marginLeft: '1rem', color: '#666' }}>
                            {_('Load')}: {loadState || '—'}
                        </span>
                        <span style={{ marginLeft: '1rem', color: '#666' }}>
                            {_('Enabled')}: {unitFileState || '—'}
                        </span>
                    </CardTitle>
                )}

                <CardTitle>
                    <div style={{ display: 'flex', gap: '1em', flexWrap: 'wrap', marginTop: '0.5rem' }}>
                        <button
                            type="button"
                            className="pf-c-button pf-m-primary"
                            disabled={controlsDisabled}
                            onClick={() => runCtl('start', _('Start'))}
                        >
                            {_('Start')}
                        </button>
                        <button
                            type="button"
                            className="pf-c-button pf-m-secondary"
                            disabled={controlsDisabled}
                            onClick={() => runCtl('stop', _('Stop'))}
                        >
                            {_('Stop')}
                        </button>
                        <button
                            type="button"
                            className="pf-m-secondary pf-c-button"
                            disabled={controlsDisabled}
                            onClick={() => runCtl('restart', _('Restart'))}
                        >
                            {_('Restart')}
                        </button>
                        {onSave && (
                            <button
                                type="button"
                                className="pf-c-button pf-m-secondary"
                                disabled={controlsDisabled}
                                onClick={() => runCtl('restart', _('Save and restart'), onSave)}
                            >
                                {_('Save and restart')}
                            </button>
                        )}
                        <button
                            type="button"
                            className="pf-c-button pf-m-secondary"
                            disabled={controlsDisabled}
                            onClick={() => runCtl('enable', _('Enable'))}
                        >
                            {_('Enable')}
                        </button>
                        <button
                            type="button"
                            className="pf-c-button pf-m-secondary"
                            disabled={controlsDisabled}
                            onClick={() => runCtl('disable', _('Disable'))}
                        >
                            {_('Disable')}
                        </button>
                    </div>
                </CardTitle>

                <CardTitle style={{ marginTop: '1rem' }}>
                    <a href={url} target="_blank" rel="noopener noreferrer">
                        {_('Online Documentation')}
                    </a>
                </CardTitle>
            </CardBody>
        </Card>
    );
}
