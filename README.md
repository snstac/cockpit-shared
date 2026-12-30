# @snstac/cockpit-shared

Shared React/TypeScript source modules for the [Sensors & Signals](https://www.snstac.com/)
family of [Cockpit](https://cockpit-project.org/) plugins
(cockpit-aiscot, cockpit-adsbcot, cockpit-dronecot, cockpit-lincot, cockpit-charontak, …).

## What's shared

| Module | Exports | Purpose |
| --- | --- | --- |
| `src/serviceCard.tsx` | `ServiceManagementCard`, `ToastMessage` | systemd unit status + start/stop/restart/enable/disable card, driven by a `serviceName` prop |
| `src/tlsCard.tsx` | `TlsUploadCard` | Expandable TLS certificate upload card; parameterized by `tlsDir`, `keyUser`, `testIdPrefix`, optional `className` (Card CSS class; defaults to `` `${testIdPrefix}-expandable-card` ``), and optional `intro` text |
| `src/envDefaultFile.ts` | `parseEnvDefault`, `serializeEnvDefault`, `shellQuoteValue`, `defaultFormFromConf`, `mergeFormValues`, `DefaultEnvLine` | Parse/serialize systemd `EnvironmentFile` (`/etc/default/<svc>`) key=value files while preserving comments, blanks, unknown keys, and `export` prefixes. `serializeEnvDefault` takes an optional trailing `addedByComment` (default `# Added by Cockpit`) |
| `src/types.ts` | `EnvVarDefinition`, `EnvVarData` | Configuration parameter type definitions |

Everything is re-exported from `src/index.ts`.

## Safe configuration edits

Read a tagged snapshot and keep it with the form. Disable save if the read fails.
Use the preview helper for display, **not** as the contents of a write.

```ts
let snapshot = await readEnvDefault('/etc/default/aiscot', params);
const form = mergeFormValues(defaultFormFromConf(params), snapshot.values);
// After editing:
const preview = previewEnvDefault(snapshot.lines, form, params);
snapshot = await saveEnvDefault(snapshot, form);
```

- Only the last assignment for a key is effective. Unchanged lines retain their
  original text, including comments, unknown keys, whitespace, quotes and line
  endings. A missing form field leaves an existing assignment alone; an empty
  string clears it. Missing required keys are appended even at their defaults.
- Values are single-line. Unterminated quotes, unexpected text after a closing
  quote, continuations and embedded CR/LF or NUL in edits are rejected. Inline
  comments begin with a whitespace-separated `#` or `;` outside quotes.
- `previewEnvDefault` masks password, passcode, secret, token and common key
  assignments, including duplicates and commented settings. Set `secret: true`
  on other sensitive definitions, including URLs containing credentials.
- Saves pass the original Cockpit tag to `replace`, including `-` for a missing
  file. On `change-conflict`, reload and reconcile edits instead of retrying
  unconditionally. Retain the returned snapshot as soon as the save succeeds.

`ServiceManagementCard` polls all unit properties in one D-Bus call every four
seconds, skipping busy ticks. Pass an optional `onSave` callback for an additional
**Save and restart** action. Reject the promise on save failure to prevent a
restart. If restart alone fails, retry **Restart** without writing again.

## TLS installation

`TlsUploadCard` checks every selected file before elevation: ASCII PEM, nonempty,
up to 1 MiB each, with only certificate blocks or one private key as appropriate.
The managed host needs `/usr/bin/python3` with SSL and the service group named by
`keyUser`. Contents and the optional `keyPassword` for an encrypted PKCS#8 key
travel over stdin. The host parses each certificate and checks the client key
against the certificate, not trust or expiry. Select both for a first install;
later rotations can use the installed peer. A CA-only upload is independent.

Use a dedicated root-controlled `tlsDir` such as `/etc/aiscot/tls` (0750).
The installer serializes rotations, stages in a private directory (0700) and
publishes `client.crt`, `client.key` and/or `ca.crt` as root:service-group (0640).
Each rename is atomic, not the batch. A replacement failure restores previous
files and removes new ones. If restoration itself fails, the error identifies
the retained private backups. Paths are reported only after success.

## Consumption model: source shipping

This package ships **TypeScript/TSX source only** — there is no build step and no
`dist/`. Consumers bundle the `.ts`/`.tsx` files directly with esbuild, exactly like
their own `src/` files.

Add the dependency:

```json
"dependencies": {
    "@snstac/cockpit-shared": "github:snstac/cockpit-shared#v1.1.0"
}
```

and import:

```tsx
import {
    ServiceManagementCard,
    TlsUploadCard,
    parseEnvDefault,
    serializeEnvDefault,
    type EnvVarDefinition,
} from '@snstac/cockpit-shared';
```

## The `cockpit` import

These modules `import cockpit from 'cockpit'`. That module is **not** a dependency of
this package — it resolves in the *consumer* from its `pkg/lib` directory:

- at bundle time via the esbuild `nodePaths: ['pkg/lib']` setting in the consumer's
  `build.js`;
- at typecheck time via the consumer's tsconfig `"paths": { "*": ["./pkg/lib/*"] }`
  mapping (which resolves `cockpit` to `pkg/lib/cockpit.d.ts`).

For this package's own standalone `tsc`/`eslint` runs, a minimal ambient stub
(`src/cockpit-stub.d.ts`) declares just the API subset used here. Under `vitest`,
`cockpit` is aliased to a `vi.fn()`-based double in `test/cockpit-mock.ts`, so every
module -- including the React cards, rendered with Testing Library in jsdom -- is unit
tested without a real cockpit runtime. Coverage thresholds (100% of statements,
branches, functions and lines) are enforced by
`npm run test:coverage`.

## Development

Use Node 22.12+ on Linux with Python 3 and the OpenSSL CLI. Vitest runs the
embedded installer against temporary credentials without root or a live service.
Stylelint and its SCSS configuration are pinned separately via `npm exec` to
keep them out of the package lock. The first lint run populates the npm cache.

```sh
npm ci             # locked dev and peer dependencies
npm run stylelint -- --max-warnings 0  # recursive CSS/SCSS check
npm test           # vitest
npm run test:coverage  # offline Vitest + V8 coverage
npm run typecheck  # tsc --noEmit
npm run eslint -- --max-warnings 0     # eslint src/ test/
```

## License

Apache-2.0 — Copyright Sensors & Signals LLC.
