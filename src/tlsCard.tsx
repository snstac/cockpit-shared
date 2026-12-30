/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 */

import React, { useCallback, useState } from 'react';
import {
    Card,
    CardBody,
    CardExpandableContent,
    CardHeader,
    CardTitle,
} from '@patternfly/react-core/dist/esm/components/Card/index.js';
import cockpit from 'cockpit';
import { installTls } from './tls';
import type { ToastMessage } from './serviceCard';

const _ = cockpit.gettext;

type TlsUploadCardProps = {
    /** Canonical TLS directory, e.g. "/etc/aiscot/tls"; readable by the service system user. */
    tlsDir: string;
    /** System user (group) that must be able to read the installed files. */
    keyUser: string;
    /** Used only for verification of encrypted client keys, never persisted. */
    keyPassword?: string;
    /** Prefix for data-testid / element ids / CSS class, e.g. "aiscot". */
    testIdPrefix: string;
    /** CSS class for the Card; defaults to `${testIdPrefix}-expandable-card`. */
    className?: string;
    /** Trailing intro sentence rendered after "Upload PEM bundles to <tlsDir>.". */
    intro?: React.ReactNode;
    onToast: (t: ToastMessage) => void;
    onInstalledPaths: (paths: { cert?: string; key?: string; ca?: string }) => void;
};

export function TlsUploadCard({
    tlsDir,
    keyUser,
    keyPassword = '',
    testIdPrefix,
    className,
    intro,
    onToast,
    onInstalledPaths,
}: TlsUploadCardProps) {
    const [expanded, setExpanded] = useState(false);
    const [busy, setBusy] = useState(false);

    const onInstall = useCallback(
        async (ev: React.FormEvent<HTMLFormElement>) => {
            ev.preventDefault();
            const form = ev.currentTarget;
            const certInput = form.elements.namedItem('tls-cert') as HTMLInputElement;
            const keyInput = form.elements.namedItem('tls-key') as HTMLInputElement;
            const caInput = form.elements.namedItem('tls-ca') as HTMLInputElement;

            const certFile = certInput.files?.[0];
            const keyFile = keyInput.files?.[0];
            const caFile = caInput.files?.[0];

            if (!certFile && !keyFile && !caFile) {
                onToast({ variant: 'warning', title: _('Choose at least one file to upload.') });
                return;
            }

            setBusy(true);
            try {
                const paths = await installTls({ cert: certFile, key: keyFile, ca: caFile }, tlsDir, keyUser, keyPassword);
                onInstalledPaths(paths);
                onToast({
                    variant: 'success',
                    title: _('TLS files installed under {0}.').replace('{0}', tlsDir),
                });
                form.reset();
            } catch (e: unknown) {
                const msg = e instanceof Error ? e.message : String(e);
                onToast({
                    variant: 'danger',
                    title: _('TLS install failed: {0}').replace('{0}', msg),
                });
            } finally {
                setBusy(false);
            }
        },
        [tlsDir, keyUser, keyPassword, onToast, onInstalledPaths]
    );

    return (
        <Card
            isExpanded={expanded}
            className={className ?? `${testIdPrefix}-expandable-card`}
            data-testid={`${testIdPrefix}-tls-card`}
        >
            <CardHeader
                className="ct-card-expandable-header"
                onExpand={() => setExpanded(!expanded)}
                toggleButtonProps={{
                    id: `${testIdPrefix}-tls-expand`,
                    'aria-label': expanded ? _('Collapse TLS upload') : _('Expand TLS upload'),
                }}
            >
                <CardTitle>{_('TLS certificates')}</CardTitle>
            </CardHeader>
            <CardExpandableContent>
                <CardBody>
                    <p>
                        {_('Upload PEM bundles to')} <code>{tlsDir}</code>
                        {'. '}
                        {intro ?? _('Paths are applied to PyTAK TLS settings below.')}
                    </p>
                    <form onSubmit={onInstall}>
                        <div style={{ marginBottom: '0.75rem' }}>
                            <label style={{ display: 'block', marginBottom: 4 }}>
                                {_('Client certificate (.crt / .pem)')}
                            </label>
                            <input name="tls-cert" type="file" disabled={busy} accept=".crt,.pem,.cer,text/plain" />
                        </div>
                        <div style={{ marginBottom: '0.75rem' }}>
                            <label style={{ display: 'block', marginBottom: 4 }}>{_('Client key')}</label>
                            <input name="tls-key" type="file" disabled={busy} accept=".key,.pem,text/plain" />
                        </div>
                        <div style={{ marginBottom: '0.75rem' }}>
                            <label style={{ display: 'block', marginBottom: 4 }}>{_('CA bundle (optional)')}</label>
                            <input name="tls-ca" type="file" disabled={busy} accept=".crt,.pem,.cer,text/plain" />
                        </div>
                        <button
                            type="submit"
                            className="pf-c-button pf-m-primary"
                            disabled={busy}
                        >
                            {busy ? _('Installing…') : _('Install TLS files')}
                        </button>
                    </form>
                </CardBody>
            </CardExpandableContent>
        </Card>
    );
}
