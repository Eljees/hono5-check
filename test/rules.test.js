'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { scanText } = require('../src/rules')
const { lex, imports } = require('../src/lex')

const rules = (src, opts) => scanText(src, 'a.ts', opts).map((x) => `${x.line}:${x.level}:${x.rule}`)
const app = "import { Hono } from 'hono'\nconst app = new Hono()\n"

test('removed entries, in every import form', () => {
  assert.deepStrictEqual(rules("import { serveStatic } from 'hono/bun'"), ['1:error:removed-entry'])
  assert.deepStrictEqual(rules('import{handle as h}from"hono/aws-lambda";'), ['1:error:removed-entry'])
  assert.deepStrictEqual(rules("export * from 'hono/vercel'"), ['1:error:removed-entry'])
  assert.deepStrictEqual(rules("const { handle } = require('hono/netlify')"), ['1:error:removed-entry'])
  assert.deepStrictEqual(rules("const x = __require('hono/netlify')"), ['1:error:removed-entry'])
  assert.deepStrictEqual(rules("const x = await import('hono/deno')"), ['1:warning:removed-entry'])
  assert.deepStrictEqual(rules("import { upgradeWebSocket } from 'npm:hono/deno'"), ['1:error:removed-entry'])
})

test('entries that still exist and pinned v4 specifiers are fine', () => {
  assert.deepStrictEqual(rules("import { env } from 'hono/adapter'\nimport { cors } from 'hono/cors'\nimport { serveStatic } from '@hono/bun'"), [])
  assert.deepStrictEqual(rules("import { upgradeWebSocket } from 'npm:hono@4.13.0/deno'"), [])
})

test('cloudflare-pages says there is no replacement', () => {
  assert.match(scanText("import { handle } from 'hono/cloudflare-pages'", 'a.ts')[0].message, /no replacement/)
})

test('comments, templates and strings are not imports', () => {
  assert.deepStrictEqual(rules("/**\n * import { serveStatic } from 'hono/bun'\n */\n// import 'hono/bun'\n"), [])
  assert.deepStrictEqual(rules("const t = `import { serveStatic } from 'hono/bun'`"), [])
  assert.deepStrictEqual(rules('const t = "import { serveStatic } from \'hono/bun\'"'), [])
  assert.deepStrictEqual(rules("const t = `${x ? `a` : '}'} import 'hono/bun'`\nimport 'hono/bun'"), ['2:error:removed-entry'])
  assert.deepStrictEqual(rules("const re = /['\"`]/g\nimport 'hono/bun'"), ['2:error:removed-entry'])
  assert.deepStrictEqual(rules("const el = <p>Don't</p>\nimport 'hono/bun'"), ['2:error:removed-entry'])
})

test('removed named exports, also across lines and renamed', () => {
  assert.deepStrictEqual(rules("import {\n  getColorEnabled,\n  getColorEnabledAsync as g\n} from 'hono/utils/color'"), ['4:error:removed-export'])
  assert.deepStrictEqual(rules("import { getPath } from 'hono/utils/url'"), [])
  assert.deepStrictEqual(rules("import type { UnOfficalStatusCode } from 'hono/utils/http-status'"), ['1:error:removed-export'])
  assert.deepStrictEqual(rules("import type { UnOfficalStatusCode } from 'hono/utils/http-status'", { published: true }), [])
})

test('app.mount and app.fire only on Hono apps', () => {
  assert.deepStrictEqual(rules(app + "app.mount('/x', h)\napp.fire()"), ['3:error:removed-method', '4:error:removed-method'])
  assert.deepStrictEqual(rules("import { hc } from 'hono/client'\nconst app = createApp(App)\napp.mount('#app')"), [])
  assert.deepStrictEqual(rules("import type { Hono } from 'hono'\nexport const f = (api: Hono) => api.mount('/x', h)"), ['2:error:removed-method'])
  assert.deepStrictEqual(rules(app + "app.all('/x/*', mount(h))"), [])
  assert.deepStrictEqual(rules("import { Hono } from 'hono'\nexport default new Hono()\n  .get('/', h)\n  .mount('/', h)"), ['4:error:removed-method'])
  assert.deepStrictEqual(rules(app + "createApp(App).mount('#app')"), [])
})

test('apps made from a known app with basePath retain removed-method checks', () => {
  assert.deepStrictEqual(rules(app + [
    "const api = app.basePath('/api')",
    "const v1 = api.basePath('/v1')",
    "api.mount('/x', h)",
    'v1.fire()'
  ].join('\n')), ['5:error:removed-method', '6:error:removed-method'])
})

test('apps from a Hono factory are detected with a named import alias and a type argument', () => {
  assert.deepStrictEqual(rules([
    "import { createFactory as makeFactory } from 'hono/factory'",
    'const $factory = makeFactory<Env>()',
    'const $app = $factory.createApp()',
    "const api = $app.basePath('/api')",
    "api.mount('/x', h)",
    '$app.fire()'
  ].join('\n')), ['5:error:removed-method', '6:error:removed-method'])
})

test('hono/factory CommonJS destructuring is recognised', () => {
  assert.deepStrictEqual(rules([
    "const { createFactory: makeFactory } = require('hono/factory')",
    'const factory = makeFactory()',
    'const router = factory.createApp()',
    'router.fire()'
  ].join('\n')), ['4:error:removed-method'])
})

test('Vue and unrelated factories and basePath methods are not Hono apps', () => {
  assert.deepStrictEqual(rules(app + [
    "import { createApp } from 'vue'",
    "import { createMiddleware } from 'hono/factory'",
    "import { createFactory } from './factory.js'",
    'const factory = createFactory()',
    'const unrelated = factory.createApp()',
    "unrelated.mount('#app')",
    "const scoped = otherRouter.basePath('/api')",
    'scoped.fire()',
    'const x = createApp(App)',
    "x.mount('#app')",
    '// const notAnApp = app.basePath("/example")',
    "notAnApp.mount('/x', h)"
  ].join('\n')), [])
})

test('req.routePath and req.matchedRoutes, not the new helpers', () => {
  assert.deepStrictEqual(rules(app + 'app.use((c) => c.req.routePath)\nc.req.matchedRoutes.map(f)'), ['3:error:removed-req-property', '4:error:removed-req-property'])
  assert.deepStrictEqual(rules(app + "import { routePath } from 'hono/route'\nroutePath(c)"), [])
  assert.deepStrictEqual(rules("import { Hono } from 'hono'\nc.req.routePath", { published: true }), ['2:warning:removed-req-property'])
})

test('options that v5 ignores in silence', () => {
  assert.deepStrictEqual(rules("import { bearerAuth } from 'hono/bearer-auth'\nbearerAuth({ token, invalidTokenMessage: 'x' })"), ['2:error:bearer-auth-option'])
  assert.deepStrictEqual(rules("import { bearerAuth } from 'hono/bearer-auth'\nbearerAuth({ token, invalidToken: { message: 'x' } })"), [])
  assert.deepStrictEqual(rules("import { toSSG } from '@hono/node-server/ssg'\ntoSSG(app, fs, {\n  beforeRequestHook\n})"), ['2:error:ssg-hook'])
  assert.deepStrictEqual(rules("import { toSSG } from 'hono/ssg'\ntoSSG(app, fs, { plugins: [{ beforeRequestHook }] })"), [])
})

test('signed cookies, json(undefined) and routes', () => {
  assert.deepStrictEqual(rules("import { getCookie, setSignedCookie } from 'hono/cookie'"), ['1:warning:signed-cookie'])
  assert.deepStrictEqual(rules("import { getCookie } from 'hono/cookie'"), [])
  assert.deepStrictEqual(rules(app + "app.get('/', (c) => c.json(undefined, 204))\napp.get('/', (c) => c.json())\napp.get('/', (c) => c.json(null))"), ['3:error:json-undefined', '4:error:json-undefined'])
  assert.deepStrictEqual(rules(app + "const b = await c.req.json()"), [])
  assert.deepStrictEqual(rules(app + "app.get('/files/*/:name?', h)\napp.get('/x*y', h)\napp.get('/x*/y', h)\napp.on('GET', ['/a', '/b/*/:c?'], h)\napp.use('/api/*', h)"),
    ['3:error:wildcard-optional-param', '4:warning:mid-segment-wildcard', '6:error:wildcard-optional-param'])
  assert.deepStrictEqual(rules(app + "const glob = '/src/*.ts'\nfiles.push('/x/a*b')"), [])
})

test('json() of a fetch response is not c.json()', () => {
  assert.deepStrictEqual(rules(app + "const c = await fetch(u)\nconst d = await c.json()"), [])
  assert.deepStrictEqual(rules(app + "const f = async () => { const c = await fetch(u); return c.json() }"), [])
  assert.deepStrictEqual(rules(app + "const f = (c) => c.json().then(g)"), [])
  assert.deepStrictEqual(rules(app + "app.get('/', async (c) => { const a = await c.req.json(); return c.json() })"), ['3:error:json-undefined'])
})

test('disable comments', () => {
  assert.deepStrictEqual(rules("import 'hono/bun' // hono5-check-disable-line\n// hono5-check-disable-next-line\nimport 'hono/deno'"), [])
})

test('import clauses', () => {
  const i = imports(lex("import a from 'a'\nimport { b } from 'b'\nimport type { c } from 'c'\nimport 'd'"))
  assert.deepStrictEqual(i.map((x) => [x.spec, !!x.typeOnly]), [['a', false], ['b', false], ['c', true], ['d', false]])
})

test('route and params read after await next()', () => {
  const pre = "import { createMiddleware } from 'hono/factory'\nimport { routePath } from 'hono/route'\n"
  assert.deepStrictEqual(rules(pre + 'app.use(async (c, next) => {\n  routePath(c)\n  try { await next() } finally {\n    log(routePath(c), c.req.param("id"))\n  }\n})'), ['6:warning:route-after-next', '6:warning:route-after-next'])
  assert.deepStrictEqual(rules(pre + 'app.use(async (c, next) => { await next() })\napp.get("/:id", (c) => c.text(c.req.param("id") + routePath(c)))'), [])
  assert.deepStrictEqual(rules(pre + 'app.use(async (c, next) => { await next(); routePath(c, -1) })'), [])
  assert.match(scanText(pre + 'app.use(async (c, next) => { await next(); log(c.req.routePath) })', 'a.ts')[0].message, /routePath\(c, -1\)/)
})

test('await next() in another function or before an early return does not count', () => {
  const pre = "import { Hono } from 'hono'\n"
  assert.deepStrictEqual(rules(pre + 'const gate = async (c, next) => {\n await next()\n}\napp.get("/:id", async (c) => { if (a) { return f(c.req.param("id")) } })'), [])
  assert.deepStrictEqual(rules(pre + 'const gate = async (c, next) => {\n if (skip) { await next(); return }\n f(c.req.param("id"))\n}'), [])
  assert.deepStrictEqual(rules(pre + 'async function log (c, next) {\n await next()\n if (c.res.ok) { f(c.req.param("id")) }\n}'), ['4:warning:route-after-next'])
})

test('a branch that ends in return does not reach the code below it', () => {
  const pre = "import { routePath } from 'hono/route'\n"
  const mw = (body) => rules(pre + `const mw = async (c, next) => {\n${body}\n}`)
  assert.deepStrictEqual(mw('if (!t) { try { await next(); end() } catch (e) { throw e }\n return }\n f(routePath(c))'), [])
  assert.deepStrictEqual(mw('if (a) { await next(); if (b) return }\n f(routePath(c))'), ['4:warning:route-after-next'])
  assert.deepStrictEqual(mw('try { await next(); done(); return } finally {\n f(routePath(c)) }'), ['4:warning:route-after-next'])
})

test('a helper called after next() counts, one called before does not', () => {
  const pre = "import { routePath } from 'hono/route'\n"
  const mw = (call) => rules(pre + `const mw = async (c, next) => {\n const end = (e) => { try { a() } finally { f(routePath(c)) } }\n ${call}\n}`)
  assert.deepStrictEqual(mw('await next(); end()'), ['3:warning:route-after-next'])
  assert.deepStrictEqual(mw('end(); await next()'), [])
})

test("the middleware's own parameter is still there after next()", () => {
  const mw = (p) => rules(`import { Hono } from 'hono'\napi.use('${p}', async (c, next) => {\n await next()\n f(c.req.param('id'))\n})`)
  assert.deepStrictEqual(mw('/projects/:id/*'), [])
  assert.deepStrictEqual(mw('/projects/:idx/*'), ['4:warning:route-after-next'])
  assert.deepStrictEqual(mw('*'), ['4:warning:route-after-next'])
})
