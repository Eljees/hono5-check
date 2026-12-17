'use strict'
// What Hono 5 removed or changed, applied to one source file. Every rule here was
// run against the published 4.13.27 and 5.0.3 packages (see test/behaviour.test.js).

const { lex, lineIndex, imports, importedNames } = require('./lex')
const DATA = require('../data/hono5.json')

const ENTRY_RE = new RegExp(`^(?:npm:/?)?hono(?:@([^/]+))?/(${Object.keys(DATA.adapters).join('|')})$`)
const SIGNED = ['setSignedCookie', 'getSignedCookie', 'generateSignedCookie', 'parseSigned', 'serializeSigned']
const HONO_SPEC = /^(?:npm:\/?|jsr:\/?)?(?:@hono\/|hono(?:@[^/]+)?(?:\/|$))/
const ROUTE_CALL = /\.\s*(?:get|post|put|delete|patch|options|all|use|on|basePath|route|openapi)\s*(?:<[^()]*>)?\(\s*(?:[^()]*[,[]\s*)?$/

const esc = (s) => s.replace(/[$]/g, '\\$&')

// opts.published: the file belongs to a package on npm, so only report what breaks at run time
function scanText (text, file, opts = {}) {
  if (!/hono/i.test(text)) return []
  const lexed = lex(text)
  const { code, strings } = lexed
  const lineOf = lineIndex(text)
  const lines = text.split('\n')
  const found = []
  const add = (level, rule, pos, message, extra) => {
    const line = lineOf(pos)
    if (/hono5-check-disable-line/.test(lines[line - 1]) || (line > 1 && /hono5-check-disable-next-line/.test(lines[line - 2]))) return
    if (found.some((f) => f.rule === rule && f.line === line && f.message === message)) return
    found.push({ level, rule, file, line, message, ...extra })
  }
  const each = (re, fn) => { for (const m of code.matchAll(re)) fn(m) }

  const imps = imports(lexed)
  const usesHono = imps.some((i) => HONO_SPEC.test(i.spec))
  const from = (spec) => imps.filter((i) => i.spec.replace(/^npm:\/?/, '').replace(/^hono@[^/]+/, 'hono') === spec)

  for (const i of imps) {
    const m = ENTRY_RE.exec(i.spec)
    if (!m || (m[1] && /^[\^~]?4/.test(m[1]))) continue // npm:hono@4/bun stays on v4
    if (opts.published && i.typeOnly) continue
    const pkg = DATA.adapters[m[2]].package
    const fix = pkg
      ? `Import from ${pkg} instead; it also works with hono >=${DATA.adaptersAcceptV4From}, so you can switch before upgrading.`
      : 'It has no replacement: Hono points to Cloudflare Workers with static assets (@hono/cloudflare-workers).'
    add(i.kind === 'dynamic' ? 'warning' : 'error', 'removed-entry', i.pos,
      `"hono/${m[2]}" does not exist in Hono 5 (ERR_PACKAGE_PATH_NOT_EXPORTED). ${fix}`, { entry: m[2], kind: i.kind })
  }

  for (const [spec, names] of Object.entries(DATA.removedExports)) {
    for (const i of from(spec)) {
      for (const name of importedNames(i.clause)) {
        if (!Object.hasOwn(names, name) || (opts.published && i.typeOnly)) continue
        add('error', 'removed-export', i.pos, `${name} is no longer exported by "${spec}". ${names[name]}`)
      }
    }
  }

  if (!usesHono) return found

  // Variables that hold a Hono app: const app = new Hono(), (app: Hono) => …
  const apps = new Set()
  each(/(?:\b(?:const|let|var)\s+|[;,{}]\s*)([\w$]+)\s*(?::[^=;]+)?=\s*(?:\/\*[^*]*\*\/\s*)?new\s+(?:Hono|OpenAPIHono)\b/g, (m) => apps.add(m[1]))
  each(/\b([\w$]+)\s*\??:\s*(?:Hono|OpenAPIHono)\b/g, (m) => apps.add(m[1]))
  const factoryCreators = new Set()
  for (const i of from('hono/factory')) {
    if (i.typeOnly) continue
    const bindings = /\{([^}]*)\}/.exec(i.clause)?.[1] || ''
    for (const binding of bindings.split(',')) {
      const m = /^createFactory(?:\s*(?:as\s+|:\s*)([\w$]+))?$/.exec(binding.trim())
      if (m) factoryCreators.add(m[1] || 'createFactory')
    }
  }
  const factories = new Set()
  each(/\b(?:const|let|var)\s+([\w$]+)\s*(?::[^=;\n]+)?=\s*([\w$]+)(?:\s*\.\s*(basePath|createApp))?\s*(?:<[^;()]*?>\s*)?\(/g,
    ([, name, receiver, method]) => {
      if (!method && factoryCreators.has(receiver)) factories.add(name)
      if ((method === 'basePath' && apps.has(receiver)) || (method === 'createApp' && factories.has(receiver))) apps.add(name)
    })
  const REMOVED_METHODS = {
    fire: 'Use fire(app) from @hono/service-worker.',
    mount: 'Use app.all(\'/path/*\', mount(handler)) with mount() from hono/mount.'
  }
  if (apps.size) {
    each(new RegExp(`(?<![\\w$.])(?:${[...apps].map(esc).join('|')})\\s*\\.\\s*(fire|mount)\\s*\\(`, 'g'), (m) => {
      add('error', 'removed-method', m.index, `app.${m[1]}() was removed: this throws "is not a function" in Hono 5. ${REMOVED_METHODS[m[1]]}`)
    })
  }

  // new Hono().get(…).mount('/path', handler)
  if (/\bnew\s+(?:Hono|OpenAPIHono)\b/.test(code)) {
    each(/\)\s*\.\s*mount\s*\(\s*(?=['"])/g, (m) => {
      if (text[m.index + m[0].length + 1] !== '/') return
      add('error', 'removed-method', m.index + m[0].lastIndexOf('.'), `app.mount() was removed: this throws "is not a function" in Hono 5. ${REMOVED_METHODS.mount}`)
    })
  }

  // Since v5 the request goes back to the middleware's own route after next(), so reading the
  // route or its parameters there no longer gives those of the handler. Not in the official guide.
  const nexts = []
  each(/\bawait\s+next\s*\(\s*\)/g, (m) => {
    const end = m.index + m[0].length
    if (/\breturn\s+$/.test(code.slice(Math.max(0, m.index - 20), m.index)) || /^\s*;?\s*return\b/.test(code.slice(end, end + 40))) return
    const fn = enclosingFunction(code, m.index)
    if (fn !== -1) nexts.push({ end, fn, until: reachEnd(code, end, fn) })
  })
  const directlyAfter = (pos) => {
    if (!nexts.some((n) => n.end <= pos && pos < n.until)) return false
    const fn = enclosingFunction(code, pos)
    return nexts.some((n) => n.end <= pos && pos < n.until && n.fn === fn)
  }
  // Also a helper declared inside the middleware and called after next(): const done = () => { routePath(c) }
  const afterNext = (pos) => {
    if (!nexts.length) return false
    if (directlyAfter(pos)) return true
    const fn = enclosingFunction(code, pos)
    if (fn === -1) return false
    const head = code.slice(Math.max(0, fn - 400), fn)
    const name = /(?:\b(?:const|let|var)\s+([\w$]+)\s*=\s*(?:async\s*)?\([^;{}]*\)\s*=>\s*|\bfunction\s+([\w$]+)\s*\([^;{}]*\)\s*)$/.exec(head)
    const outer = name ? enclosingFunction(code, fn - name[0].length) : -1
    if (outer === -1) return false
    const close = blockEnd(code, outer)
    for (const m of code.slice(outer, close).matchAll(new RegExp(`(?<![\\w$.])${esc(name[1] || name[2])}\\s*\\(`, 'g'))) {
      if (directlyAfter(outer + m.index)) return true
    }
    return false
  }
  each(/(?<![\w$])(?:req|request)\s*\??\.\s*(routePath|matchedRoutes)\b/g, (m) => {
    if (!/\breq\b/.test(m[0]) && !/[\w$]\.$/.test(code.slice(Math.max(0, m.index - 2), m.index))) return
    add(opts.published ? 'warning' : 'error', 'removed-req-property', m.index,
      `c.req.${m[1]} is undefined in Hono 5, without any error. Use ${m[1]}(${m[1] === 'routePath' && afterNext(m.index) ? 'c, -1' : 'c'}) from hono/route.`)
  })

  if (nexts.length) {
    if (from('hono/route').some((i) => importedNames(i.clause).includes('routePath'))) {
      each(/(?<![\w$.])routePath\s*\(\s*[\w$]+\s*\)/g, (m) => {
        if (afterNext(m.index)) add('warning', 'route-after-next', m.index, 'After await next(), routePath(c) returns the path of this middleware in Hono 5 (e.g. "/*"), not the one of the handler. Use routePath(c, -1) for the last matched route.')
      })
    }
    // .use('/projects/:id/*', async (c, next) => { await next(); c.req.param('id') }) keeps working
    const ownParam = (m) => {
      const key = strings.find((x) => x.start >= m.index + m[0].length)
      if (!key || code.slice(m.index + m[0].length, key.start).trim()) return false
      const fn = enclosingFunction(code, m.index)
      const route = strings.filter((x) => x.end <= fn).pop()
      return !!route && /^\s*,[^;{}]*$/.test(code.slice(route.end, fn)) &&
        /\.\s*(?:use|get|post|put|patch|delete|all)\s*\(\s*$/.test(code.slice(Math.max(0, route.start - 40), route.start)) &&
        new RegExp(`:${esc(key.value)}(?![\\w-])`).test(route.value)
    }
    each(/(?<![\w$])(?:c|ctx|context)\s*\.\s*req\s*\.\s*param\s*\(/g, (m) => {
      if (afterNext(m.index) && !ownParam(m)) add('warning', 'route-after-next', m.index, 'After await next(), c.req.param() only has the parameters of this middleware\'s own path in Hono 5; those of the handler are missing.')
    })
  }

  if (from('hono/bearer-auth').length) {
    each(/\b(noAuthenticationHeaderMessage|invalidAuthenticationHeaderMessage|invalidTokenMessage)\s*:/g, (m) => {
      const key = m[1].replace(/Message$/, '')
      add('error', 'bearer-auth-option', m.index, `bearerAuth() ignores ${m[1]} in Hono 5 and answers with its default text. Use ${key}: { message }.`)
    })
  }

  if (/\btoSSG\s*\(/.test(code)) {
    each(/\btoSSG\s*\(/g, (m) => {
      const call = balanced(code, m.index + m[0].length - 1)
      if (/\bplugins\b/.test(call)) return
      const h = /\b(beforeRequestHook|afterResponseHook|afterGenerateHook)\b/.exec(call)
      if (h) add('error', 'ssg-hook', m.index, `toSSG() ignores the ${h[1]} option in Hono 5. Pass plugins: [{ ${h[1]} }, defaultPlugin()].`)
    })
  }

  const signed = [...from('hono/cookie'), ...from('hono/utils/cookie')]
  for (const i of signed) {
    const names = importedNames(i.clause).filter((x) => SIGNED.includes(x))
    if (!names.length || (opts.published && i.typeOnly)) continue
    add(opts.published ? 'notice' : 'warning', 'signed-cookie', i.pos,
      `${names.join(', ')}: Hono 5 signs the cookie name too, so cookies issued by v4 fail verification (getSignedCookie returns false). Users with one are signed out once.`)
  }

  each(/(?<![\w$])(c|ctx|context)\s*\.\s*json\s*\(\s*(?:undefined\s*[,)]|\))/g, (m) => {
    // const c = await fetch(url); await c.json() reads a Response. The one of a Hono context is not a promise.
    if (!m[0].includes('undefined')) {
      if (/\bawait\s*\(*\s*$/.test(code.slice(Math.max(0, m.index - 20), m.index)) || /^\s*\.\s*(?:then|catch|finally)\b/.test(code.slice(m.index + m[0].length, m.index + m[0].length + 40))) return
      const fn = enclosingFunction(code, m.index)
      if (new RegExp(`(?:\\b(?:const|let|var)\\s+|[;,{]\\s*)${m[1]}\\s*=(?![=>])`).test(code.slice(Math.max(0, fn), m.index))) return
    }
    add('error', 'json-undefined', m.index, 'c.json(undefined) throws a TypeError in Hono 5 (it sent an empty body before). Use c.body(null) or pass null.')
  })

  for (const s of strings) {
    if (!s.value.startsWith('/') || !s.value.includes('*')) continue
    if (!ROUTE_CALL.test(code.slice(Math.max(0, s.start - 200), s.start))) continue
    if (/\/\*\/:[\w-]+(?:\{[^}]*\})?\?(?:\/|$)/.test(s.value)) {
      add('error', 'wildcard-optional-param', s.start, `"${s.value}": an optional parameter right after a wildcard is not supported in Hono 5; the router throws and every request of the app fails.`)
    } else if (/[^/*]\*[^/*]/.test(s.value.replace(/\{[^}]*\}/g, ''))) {
      add('warning', 'mid-segment-wildcard', s.start, `"${s.value}": a * in the middle of a segment is a literal character in Hono 5, so this route stops matching.`)
    }
  }
  return found
}

// Position of the `{` that opens the function around `pos`, or -1.
function enclosingFunction (code, pos) {
  let depth = 0
  for (let i = pos - 1, stop = Math.max(0, pos - 100_000); i >= stop; i--) {
    if (code[i] === '}') depth++
    else if (code[i] === '{' && depth-- === 0) {
      depth = 0
      const head = code.slice(Math.max(0, i - 400), i).trimEnd()
      if (head.endsWith('=>')) return i
      if (!head.endsWith(')')) continue // try, finally, else, object literal
      let paren = 0
      let j = head.length - 1
      for (; j >= 0; j--) if (head[j] === ')') paren++; else if (head[j] === '(' && --paren === 0) break
      if (!/\b(?:if|for|while|switch|catch|with|await)\s*$/.test(head.slice(0, Math.max(0, j)))) return i
    }
  }
  return -1
}

// Position of the `}` that closes the `{` at `open`.
function blockEnd (code, open) {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '{') depth++
    else if (code[i] === '}' && --depth === 0) return i
  }
  return code.length
}

// Where the code that can run after `pos` stops: the end of the first block around it, inside
// the function at `fn`, that finishes with a return or a throw. if (x) { await next(); return }
function reachEnd (code, pos, fn) {
  let depth = 0
  let tail = '' // what follows pos in the current block, without nested blocks
  for (let i = pos; i < code.length; i++) {
    const ch = code[i]
    if (ch === '{') { depth++; continue }
    if (ch !== '}') { if (!depth) tail += ch; continue }
    if (depth) { depth--; if (!depth) tail += ';'; continue }
    const handled = /^\s*(?:catch|finally)\b/.test(code.slice(i + 1, i + 40))
    if (!handled && /(?:^|[;\s])(?:return|throw)\b[^;]*;?\s*$/.test(tail) && !/\b(?:if|else|for|while)\b[^;]*\b(?:return|throw)\b[^;]*;?\s*$/.test(tail)) return i
    tail = ''
    if (enclosingFunction(code, i) !== fn || i >= blockEnd(code, fn)) return i
  }
  return code.length
}

function balanced (code, open) {
  let depth = 0
  for (let i = open; i < code.length; i++) {
    if (code[i] === '(') depth++
    else if (code[i] === ')' && --depth === 0) return code.slice(open, i + 1)
  }
  return code.slice(open)
}

module.exports = { scanText, DATA }
