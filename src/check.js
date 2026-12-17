'use strict'
// hono5-check: what breaks when a project moves from Hono 4 to 5. No dependencies.

const fs = require('fs')
const path = require('path')
const { satisfies, allowsBelow } = require('./semver')
const { scanText, DATA } = require('./rules')
const { lex, imports } = require('./lex')
const { indexUrl } = require('./anchor')

const readJSON = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return null } }
const readText = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return null } }
const list = (d) => { try { return fs.readdirSync(d) } catch { return [] } }
const posix = (p) => p.split(path.sep).join('/')
const majorOf = (v) => { const m = /^(\d+)\./.exec(String(v || '')); return m ? +m[1] : null }
function allows (range, version) {
  if (typeof range !== 'string') return null
  try { return satisfies(version, range) } catch { return null } // workspace:, catalog:, git URLs…
}

// ---------------------------------------------------------------- published packages
const JS = /\.(?:js|mjs|cjs)$/i

function jsFiles (dir, out = [], depth = 0) {
  if (depth > 12) return out
  for (const ent of list(dir)) {
    if (ent === 'node_modules' || ent.startsWith('.')) continue
    const f = path.join(dir, ent)
    let st
    try { st = fs.lstatSync(f) } catch { continue }
    if (st.isDirectory()) jsFiles(f, out, depth + 1)
    else if (st.isFile() && JS.test(ent) && st.size < 8_000_000) out.push(f)
  }
  return out
}

// Files that `import 'pkg'` can load: every run-time target of exports["."], or module/main.
function mainTargets (pj) {
  const out = []
  const collect = (v) => {
    if (typeof v === 'string') out.push(v)
    else if (Array.isArray(v)) v.forEach(collect)
    else if (v) for (const [k, x] of Object.entries(v)) if (!k.startsWith('types')) collect(x)
  }
  const e = pj.exports
  if (e) collect(typeof e === 'object' && !Array.isArray(e) && Object.keys(e).some((k) => k.startsWith('.')) ? e['.'] : e)
  else { if (pj.module) out.push(pj.module); out.push(typeof pj.main === 'string' ? pj.main : 'index.js') }
  return out
}

function resolveFile (base, files) {
  for (const s of ['', '.js', '.mjs', '.cjs', '/index.js', '/index.mjs', '/index.cjs']) if (files.has(base + s)) return base + s
  return null
}

// Scans the JavaScript a package ships. A finding is `main: true` when the file is loaded
// by importing the package itself, not only one of its subpaths or its CLI.
function scanPackage (dir, pj = readJSON(path.join(dir, 'package.json')) || {}) {
  const files = new Set(jsFiles(dir))
  const findings = []
  for (const f of files) {
    const text = readText(f)
    if (text && /hono/i.test(text)) findings.push(...scanText(text, posix(path.relative(dir, f)), { published: true }))
  }
  if (findings.length) {
    const reach = new Set()
    const queue = mainTargets(pj).map((t) => resolveFile(path.join(dir, t), files)).filter(Boolean)
    while (queue.length) {
      const f = queue.pop()
      if (reach.has(f)) continue
      reach.add(f)
      for (const i of imports(lex(readText(f) || ''))) {
        if (i.kind === 'dynamic' || !/^\.\.?(?:\/|$)/.test(i.spec)) continue
        const t = resolveFile(path.resolve(path.dirname(f), i.spec), files)
        if (t) queue.push(t)
      }
    }
    for (const x of findings) x.main = reach.has(path.join(dir, x.file))
  }
  return { files: files.size, findings }
}

// ---------------------------------------------------------------- installed tree
// Map of real folder -> { name, version, dir, pj }, for npm, yarn (node_modules) and pnpm.
function installed (root) {
  const tree = new Map()
  const seen = new Set()
  const visit = (dir, depth) => {
    if (depth > 12) return
    let real
    try { real = fs.realpathSync(dir) } catch { return }
    if (seen.has(real)) return
    seen.add(real)
    for (const ent of list(real)) {
      if (ent === '.pnpm') { for (const s of list(path.join(real, ent))) visit(path.join(real, ent, s, 'node_modules'), depth + 1); continue }
      if (ent.startsWith('.')) continue
      for (const rel of ent.startsWith('@') ? list(path.join(real, ent)).map((s) => path.join(ent, s)) : [ent]) {
        let pdir
        try { pdir = fs.realpathSync(path.join(real, rel)) } catch { continue }
        if (tree.has(pdir)) continue
        const pj = readJSON(path.join(pdir, 'package.json'))
        if (!pj || !pj.name) continue
        tree.set(pdir, { name: pj.name, version: pj.version, dir: pdir, pj })
        visit(path.join(pdir, 'node_modules'), depth + 1)
      }
    }
  }
  visit(path.join(root, 'node_modules'), 0)
  return tree
}

const where = (x) => `${x.file}:${x.line}`
const LABEL = {
  'removed-export': 'imports a removed export',
  'removed-method': 'calls app.mount() or app.fire()',
  'removed-req-property': 'reads c.req.routePath or c.req.matchedRoutes',
  'route-after-next': 'reads the route or its parameters after next()',
  'bearer-auth-option': 'passes a removed bearerAuth option',
  'ssg-hook': 'passes hooks that toSSG() now ignores',
  'json-undefined': 'calls c.json(undefined)',
  'wildcard-optional-param': 'registers a route v5 rejects',
  'mid-segment-wildcard': 'registers a route that stops matching'
}
function describe (findings) {
  const uniq = [...new Set(findings.map((x) => (x.entry ? `imports hono/${x.entry}` : LABEL[x.rule]) + ` (${where(x)})`))]
  return uniq.slice(0, 3).join(', ') + (uniq.length > 3 ? ` and ${uniq.length - 3} more` : '')
}

function checkDeps (root) {
  const findings = []
  const pjText = readText(path.join(root, 'package.json')) || ''
  const pj = readJSON(path.join(root, 'package.json')) || {}
  const own = { ...pj.peerDependencies, ...pj.optionalDependencies, ...pj.devDependencies, ...pj.dependencies }
  const lineOf = (name) => { const i = pjText.split('\n').findIndex((l) => l.includes(`"${name}"`)); return i === -1 ? 1 : i + 1 }
  const rootHono = readJSON(path.join(root, 'node_modules/hono/package.json'))
  const onV5 = rootHono ? majorOf(rootHono.version) >= 5 : false
  const tree = installed(root)
  let checked = 0

  for (const { name, version, dir, pj: p } of tree.values()) {
    if (name === 'hono') continue
    const dep = (p.dependencies && p.dependencies.hono) || (p.optionalDependencies && p.optionalDependencies.hono)
    const peer = p.peerDependencies && p.peerDependencies.hono
    const range = dep || peer
    if (!range) continue
    checked++
    const ok = allows(range, DATA.v5)
    // A package with its own "hono": "^4" keeps a private v4 copy, and v4 and v5 apps and middleware mix fine.
    if (dep && ok === false) continue
    const scan = scanPackage(dir, p)
    const hard = scan.findings.filter((x) => x.level === 'error')
    const main = hard.filter((x) => x.main)
    const soft = scan.findings.filter((x) => x.level === 'warning')
    const base = { package: name, version, range, kind: dep ? 'dependency' : 'peer', file: 'package.json', line: lineOf(name), direct: Object.hasOwn(own, name), uses: scan.findings }
    const id = `${name}@${version}`

    if (ok === false) {
      const override = `"overrides": { "${name}": { "hono": "$hono" } }`
      const tail = main.length
        ? `It would not load anyway: it ${describe(main)}.`
        : scan.findings.some((x) => x.level !== 'notice')
          ? `Before overriding the range, look at this: it ${describe([...hard, ...soft])}.`
          : `Its published code uses nothing that v5 removed, so if no newer release exists, ${override} is worth trying.`
      findings.push({ ...base, level: onV5 ? 'error' : 'warning', rule: 'peer-excludes-v5',
        message: `${id} has the peer range "hono": "${range}", which excludes v5: npm install stops with ERESOLVE. ${tail}` })
      continue
    }
    if (main.length) {
      findings.push({ ...base, level: 'error', rule: 'dependency-breaks',
        message: `${id} accepts Hono 5 ("${range}") but fails when loaded with it: it ${describe(main)}. ${onV5 ? 'Look for a newer release or stay on hono@4.' : 'npm will not warn you.'}` })
    } else if (hard.length || soft.length) {
      findings.push({ ...base, level: 'warning', rule: 'dependency-may-break',
        message: `${id} accepts Hono 5 ("${range}"), but part of it uses something v5 removed or changed. It ${describe([...hard, ...soft])}.` })
    }
  }
  for (const f of findings) f.message += ` Index: ${indexUrl(f.package)}`
  return { findings, packages: tree.size, checked, hono: rootHono ? rootHono.version : null }
}

// ---------------------------------------------------------------- project config
function checkConfig (root) {
  const findings = []
  const minor = (v) => { const m = /^v?(\d+)(?:\.(\d+))?/.exec(v.trim()); return m ? [+m[1], m[2] === undefined ? null : +m[2]] : null }
  const minNode = minor(DATA.minNode)
  const belowFloor = (v) => v && (v[0] < minNode[0] || (v[0] === minNode[0] && v[1] !== null && v[1] < minNode[1]))
  for (const f of ['.nvmrc', '.node-version']) {
    const t = readText(path.join(root, f))
    const v = t && minor(t)
    if (belowFloor(v)) {
      findings.push({ level: 'error', rule: 'node-version', file: f, line: 1, message: `Hono 5 needs Node.js ${DATA.minNode} or later; this file asks for ${t.trim()}.` })
    }
  }
  const range = readJSON(path.join(root, 'package.json'))?.engines?.node
  if (allowsBelow(range, DATA.minNode)) {
    findings.push({ level: 'warning', rule: 'node-version', file: 'package.json', line: 1,
      message: `Hono 5 needs Node.js ${DATA.minNode} or later; engines.node "${range}" allows older versions.` })
  }
  for (const f of list(root).filter((x) => /^Dockerfile(?:\..+)?$/.test(x))) {
    const lines = (readText(path.join(root, f)) || '').split(/\r?\n/)
    for (const [i, line] of lines.entries()) {
      const from = /^\s*FROM\s+(?:--platform=\S+\s+)?(?:docker\.io\/(?:library\/)?)?node:(\d+(?:\.\d+){0,2})(?=[-\s@]|$)/i.exec(line)
      if (from && belowFloor(minor(from[1]))) {
        findings.push({ level: 'error', rule: 'node-version', file: f, line: i + 1,
          message: `Hono 5 needs Node.js ${DATA.minNode} or later; this Dockerfile uses a Node.js ${from[1]} image.` })
      }
    }
  }
  for (const f of list(root).filter((x) => /^tsconfig.*\.json$/.test(x))) {
    const t = readText(path.join(root, f)) || ''
    const { code, strings } = lex(t)
    for (const s of strings) {
      if (!/^(?:node|node10|classic)$/i.test(s.value)) continue
      const key = strings[strings.indexOf(s) - 1]
      if (!key || key.value !== 'moduleResolution' || !/^\s*:\s*$/.test(code.slice(key.end, s.start))) continue
      findings.push({ level: 'error', rule: 'module-resolution', file: f, line: t.slice(0, s.start).split('\n').length,
        message: `"moduleResolution": "${s.value}" cannot resolve subpaths such as hono/cookie in Hono 5. Use "bundler", "node16" or "nodenext".` })
    }
  }
  return findings
}

// ---------------------------------------------------------------- project source
const SRC = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const SKIP = new Set(['node_modules', 'dist', 'build', 'out', 'coverage', 'vendor'])

function walk (dir, out) {
  for (const ent of list(dir)) {
    if (SKIP.has(ent) || ent.startsWith('.')) continue
    const f = path.join(dir, ent)
    let st
    try { st = fs.lstatSync(f) } catch { continue }
    if (st.isDirectory()) walk(f, out)
    else if (st.isFile() && SRC.test(ent) && !/\.min\.js$/.test(ent) && st.size < 2_000_000) out.push(f)
  }
  return out
}

function scanSource (root, paths) {
  const files = []
  const missing = []
  for (const p of paths) {
    const abs = path.resolve(root, p)
    let st
    try { st = fs.statSync(abs) } catch { missing.push(p); continue }
    if (st.isDirectory()) walk(abs, files)
    else files.push(abs)
  }
  const findings = files.flatMap((f) => scanText(readText(f) || '', posix(path.relative(root, f))))
  return { findings, files: files.length, missing }
}

// Every rule id a finding can carry, for --rule. README.md documents each one.
const RULES = [
  'removed-entry', 'removed-export', 'removed-method', 'removed-req-property', 'route-after-next', 'bearer-auth-option',
  'ssg-hook', 'signed-cookie', 'json-undefined', 'wildcard-optional-param', 'mid-segment-wildcard',
  'peer-excludes-v5', 'dependency-breaks', 'dependency-may-break', 'node-version', 'module-resolution'
]

function run (root, opts = {}) {
  const deps = checkDeps(root)
  const src = scanSource(root, opts.paths && opts.paths.length ? opts.paths : ['.'])
  const ignore = new Set(opts.ignore || [])
  const only = opts.rule && opts.rule.length ? new Set(opts.rule) : null
  const order = { error: 0, warning: 1, notice: 2 }
  const findings = [...deps.findings, ...checkConfig(root), ...src.findings]
    .filter((f) => !ignore.has(f.package) && !ignore.has(f.rule) && (!only || only.has(f.rule)))
    .sort((a, b) => order[a.level] - order[b.level] || a.file.localeCompare(b.file) || a.line - b.line)
  return { findings, hono: deps.hono, packages: deps.packages, checked: deps.checked, files: src.files, missing: src.missing }
}

module.exports = { LABEL, RULES, run, checkDeps, checkConfig, scanPackage, scanSource, installed, allows }
