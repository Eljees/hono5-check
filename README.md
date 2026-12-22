# hono5-check

Finds what breaks when you move a project from Hono 4 to [Hono 5](https://github.com/honojs/hono/releases/tag/v5.0.0): in the packages you have installed and in your own code.

```sh
npx github:jesusborobia3/hono5-check
```

Run it in the project folder after `npm install` (npm, pnpm and yarn with `node_modules` work). It has no dependencies, sends nothing anywhere and changes no files.

```
package.json:8  warning  peer-excludes-v5
    hono-openapi@1.6.0 has the peer range "hono": "^4.11.2", which excludes v5: npm install stops with ERESOLVE.
    It would not load anyway: it imports a removed export (dist/index.js:2).
src/index.ts:3  error  removed-entry
    "hono/bun" does not exist in Hono 5 (ERR_PACKAGE_PATH_NOT_EXPORTED). Import from @hono/bun instead; it also
    works with hono >=4.13.9, so you can switch before upgrading.
```

## Why not just run `tsc`?

`tsc` finds missing imports and methods in your own code, and you should run it too. It says nothing about these:

- **Dependencies.** A peer range like `^4` stops `npm install`. The check also reads the code the package ships and tells you whether the range is the only problem (then an `overrides` entry may be enough) or the package really fails with v5.
- **Changes without an error.** Each of these runs fine and does something else:

| Rule | With Hono 5 |
|---|---|
| `signed-cookie` | Cookies signed by v4 fail verification, so those users are signed out once |
| `route-after-next` | After `await next()`, `routePath(c)` returns the middleware's own path and `c.req.param()` lacks the handler's parameters. Not in the migration guide |
| `removed-req-property` | `c.req.routePath` and `c.req.matchedRoutes` are `undefined` |
| `bearer-auth-option` | `noAuthenticationHeaderMessage` and friends are ignored |
| `ssg-hook` | `toSSG(app, fs, { beforeRequestHook })` ignores the hook, so pages you filtered out are written |
| `mid-segment-wildcard` | `/x*y` stops matching `/xay` |

## When only the peer range excludes Hono 5

If the report finds only a peer range that excludes v5, test the package with
v5 before overriding the range. Choosing a version does not fix a removed API
or prove the package works at runtime.

The examples use a stand-in package, `hono-something`, that declares a
`hono` peer range of `^4.0.0`. The app already depends on `hono@5.0.0`.
Use the real package name and the Hono version your app declares.

### npm

In the root `package.json`, scope the [override](https://docs.npmjs.com/files/package.json/#overrides)
to that package. `$hono` refers to the app's direct dependency spec:

```json
{
  "overrides": {
    "hono-something": { "hono": "$hono" }
  }
}
```

In a fresh fixture project with npm **11.19.1**, `npm install` failed with
`ERESOLVE` before the override and installed Hono 5 for the add-on afterward.

### pnpm

Use the root [`pnpm-workspace.yaml`](https://pnpm.io/settings/dependency-resolution#overrides),
even for a single project:

```yaml
overrides:
  "hono-something>hono": "5.0.0"
```

With pnpm **12.30.1**, the same fixture installed with the override and
`strictPeerDependencies: true` still enabled. Keep the override in sync with
the app's Hono version; current pnpm does not read it from `package.json`.

### Yarn

Keep v5 as the app's direct dependency. Yarn's root
[`resolutions`](https://yarnpkg.com/configuration/manifest#resolutions)
select a package version; they do not widen a declared peer range. With Yarn
**4.19.0**, a fresh fixture with local packages installed v5 but reported
`YN0060` for the `^4.0.0` peer, including when a resolution pinned Hono.
For a peer-only mismatch, prefer a release of the add-on that declares v5
support over treating that warning as resolved.

If a different add-on has its own **regular dependency** on Hono and you have
tested it with v5, a root `package.json` resolution can select the version for
that dependency:

```json
{
  "resolutions": {
    "hono-with-dep/hono": "5.0.0"
  }
}
```

In a separate Yarn 4.19.0 fixture, this scoped form selected v5 instead of
the add-on's private v4 copy, using local `file:` locators for the two versions.
It is not a way to rewrite peer metadata.

## The other rules

| Rule | With Hono 5 |
|---|---|
| `removed-entry` | `hono/bun`, `hono/cloudflare-workers`, `hono/aws-lambda`… do not exist. `hono/cloudflare-pages` has no replacement |
| `removed-export` | `getColorEnabledAsync`, `checkOptionalParameter`, `getQueryStrings`, `UnOfficalStatusCode`, `SSG_DISABLED_RESPONSE` |
| `removed-method` | `app.mount()` and `app.fire()` |
| `json-undefined` | `c.json(undefined)` throws |
| `wildcard-optional-param` | A route like `/files/*/:name?` makes every request of the app fail |
| `peer-excludes-v5`, `dependency-breaks`, `dependency-may-break` | Installed packages |
| `node-version`, `module-resolution` | Node below 22.12 in `.nvmrc`, `.node-version`, `engines.node` (warning) or a `FROM node:` line of a root `Dockerfile`; `"moduleResolution": "node"` |

Packages with their own `"hono": "^4"` dependency are not reported: npm gives them a private copy, and v4 apps and middleware work inside a v5 app.

## Options

```
hono5-check [paths...] [--root <dir>] [--format text|json|github|markdown|sarif]
            [--ignore <package or rule>] [--rule <rule>] [--strict]
```

`--ignore` and `--rule` can be given more than once; `--rule` runs only the rules you name, which helps when you fix them one at a time. Exit code 1 if there are errors (with `--strict`, warnings too). To skip a line, add `// hono5-check-disable-line` or put `// hono5-check-disable-next-line` above it.

## GitHub Action

```yaml
- uses: actions/checkout@v5
- run: npm ci
- uses: jesusborobia3/hono5-check@v0
```

Inputs: `root`, `paths`, `ignore`, `strict` and `summary`.

## The index

**[Browse it on the web](https://jesusborobia3.github.io/hono5-check/)**: filter by verdict, link to any package (`#hono-openapi`) or follow the [RSS of changes](https://jesusborobia3.github.io/hono5-check/feed.xml). The CLI links each package to its row.

[`data/index.json`](data/index.json) has the verdict of every package on npm that asks for `hono` (about 2,280), rebuilt every Wednesday. On 2026-12-17 with Hono 5.0.3:

| With Hono 5 | Packages |
|---|---|
| Accepts v5 and no rule fires | 606 |
| Keeps its own copy of v4, so nothing breaks | 856 |
| Excluded only by its peer range | 765 |
| Excluded, and its code has a problem too | 31 |
| Accepts v5, but some part fails or changes | 19 |
| Accepts v5 and fails when loaded | 1 |
| Range `latest`, not classified | 4 |

## How the rules were checked

Against the published `hono@4.13.27` and `hono@5.0.3`. `test/behaviour.test.js` runs both and compares them; point it to your copies with `HONO4=… HONO5=… npm test` on Node 22.12 or later.

## Limits

- It reads text, not types. It recognises local apps from `new Hono()`, a `: Hono`
  annotation, a known app's `basePath()`, or `createApp()` on a factory made
  with `createFactory` from `hono/factory`. It does not follow apps or factories
  across files.
- Type-only changes (`c.req.json()` now returns `unknown`, `c.req.query()` may hold `undefined`) are left to `tsc`.
- "Uses nothing that v5 removed" means none of these rules matched. It is not a test run with v5.
- Yarn Plug'n'Play has no `node_modules`, so only your own code is checked.

An AI agent wrote this project. Not affiliated with Hono. MIT.
