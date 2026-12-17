'use strict'
// Runs the claims behind the rules against the real hono@4 and hono@5 packages.
// Skipped unless HONO4 and HONO5 point to them, and on Node < 22.12:
//   HONO4=/path/node_modules/hono HONO5=/other/node_modules/hono npm test
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const path = require('path')
const { pathToFileURL } = require('url')
const { DATA } = require('../src/rules')

const [M, m] = process.versions.node.split('.').map(Number)
const { HONO4, HONO5 } = process.env
const skip = !HONO4 || !HONO5 ? 'set HONO4 and HONO5' : (M < 22 || (M === 22 && m < 12)) ? 'needs Node 22.12' : false
const load = (dir, file) => import(pathToFileURL(path.resolve(dir, 'dist', file)))
const pj = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))
const both = async (fn) => [await fn(HONO4), await fn(HONO5)]

test('removed entries', { skip }, () => {
  const gone = Object.keys(pj(HONO4).exports).filter((k) => !(k in pj(HONO5).exports)).map((k) => k.slice(2)).sort()
  assert.deepStrictEqual(gone, Object.keys(DATA.adapters).sort())
})

test('removed exports', { skip }, async () => {
  const [a, b] = await both(async (d) => ({ ...await load(d, 'utils/color.js'), ...await load(d, 'utils/url.js') }))
  assert.deepStrictEqual(Object.keys(a).filter((k) => !(k in b)).sort(), ['checkOptionalParameter', 'getColorEnabledAsync', 'getQueryStrings'])
})

test('app and request', { skip }, async () => {
  const r = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const get = async (route, url, h) => {
      const app = new Hono()
      app.onError((e, c) => c.text(e.name, 500))
      app.get('/other', (c) => c.text('other'))
      app.get(route, h)
      try { const x = await app.request(url); return x.status + ' ' + await x.text() } catch (e) { return 'throws' }
    }
    return {
      methods: [typeof new Hono().fire, typeof new Hono().mount],
      props: await get('/x', '/x', (c) => c.text(`${typeof c.req.routePath} ${typeof c.req.matchedRoutes}`)),
      json: await get('/x', '/x', (c) => c.json(undefined)),
      optional: await get('/files/*/:name?', '/other', (c) => c.text('ok')),
      middle: await get('/x*y', '/xay', (c) => c.text('ok'))
    }
  })
  assert.deepStrictEqual(r, [
    { methods: ['function', 'function'], props: '200 string object', json: '200 ', optional: '200 other', middle: '200 ok' },
    { methods: ['undefined', 'undefined'], props: '200 undefined undefined', json: '500 TypeError', optional: 'throws', middle: '404 404 Not Found' }
  ])
})

test('apps returned by basePath and createApp lose the same methods', { skip }, async () => {
  const r = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const { createFactory } = await load(d, 'helper/factory/index.js')
    return [new Hono().basePath('/api'), createFactory().createApp()].map((app) => [typeof app.mount, typeof app.fire])
  })
  assert.deepStrictEqual(r, [
    [['function', 'function'], ['function', 'function']],
    [['undefined', 'undefined'], ['undefined', 'undefined']]
  ])
})

test('bearer auth, SSG hooks and signed cookies change in silence', { skip }, async () => {
  const bearer = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const { bearerAuth } = await load(d, 'middleware/bearer-auth/index.js')
    const app = new Hono()
    app.use(bearerAuth({ token: 't', noAuthenticationHeaderMessage: 'CUSTOM' }))
    return (await app.request('/')).text()
  })
  assert.deepStrictEqual(bearer, ['CUSTOM', 'Unauthorized'])
  const hook = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const { toSSG } = await load(d, 'helper/ssg/index.js')
    let n = 0
    const app = new Hono()
    app.get('/', (c) => c.html('x'))
    await toSSG(app, { writeFile: async () => {}, mkdir: async () => {} }, { beforeRequestHook: (r) => { n++; return r } })
    return n
  })
  assert.deepStrictEqual(hook, [1, 0])
  const { generateSignedCookie } = await load(HONO4, 'helper/cookie/index.js')
  const cookie = (await generateSignedCookie('a', 'v', 'secret')).split(';')[0]
  const read = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const { getSignedCookie } = await load(d, 'helper/cookie/index.js')
    const app = new Hono()
    app.get('/', async (c) => c.json(await getSignedCookie(c, 'secret', 'a')))
    return (await app.request('/', { headers: { cookie } })).json()
  })
  assert.deepStrictEqual(read, ['v', false])
})

test('after next(), the request is back on the middleware route', { skip }, async () => {
  const r = await both(async (d) => {
    const { Hono } = await load(d, 'index.js')
    const { routePath } = await load(d, 'helper/route/index.js')
    const app = new Hono()
    let seen
    app.use('*', async (c, next) => { await next(); seen = [routePath(c), routePath(c, -1), c.req.param()] })
    app.get('/items/:id', (c) => c.text('ok'))
    await app.request('/items/1')
    return seen
  })
  assert.deepStrictEqual(r, [['/items/:id', '/items/:id', { id: '1' }], ['/*', '/items/:id', {}]])
})
