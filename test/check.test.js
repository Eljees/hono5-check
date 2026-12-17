'use strict'
const test = require('node:test')
const assert = require('node:assert')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')
const { run, RULES } = require('../src/check')
const BIN = path.join(__dirname, '../bin/hono5-check.js')

function project (files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hono5-check-'))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), typeof c === 'string' ? c : JSON.stringify(c, null, 2))
  }
  return dir
}
const hono = (v) => ({ 'node_modules/hono/package.json': { name: 'hono', version: v } })
const plugin = (pj, js, name = 'plug') => ({ [`node_modules/${name}/package.json`]: { name, version: '1.0.0', main: 'index.js', ...pj }, [`node_modules/${name}/index.js`]: js })
const got = (dir) => run(dir).findings.map((x) => `${x.file}:${x.line}:${x.level}:${x.rule}`)
const root = { 'package.json': { dependencies: { plug: '^1.0.0' } } }

test('open peer range and a removed entry in the main file', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' } }, "import { getConnInfo } from 'hono/bun'") })
  assert.deepStrictEqual(got(dir), ['package.json:3:error:dependency-breaks'])
})

test('the same entry in an optional subpath is only a warning', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' }, exports: { '.': './index.js', './bun': './bun.js' } }, "import './core.js'"), 'node_modules/plug/core.js': '', 'node_modules/plug/bun.js': "import { serveStatic } from 'hono/bun'" })
  assert.deepStrictEqual(got(dir), ['package.json:3:warning:dependency-may-break'])
})

test('a removed entry reached through relative imports is an error', () => {
  const dir = project({ ...root, ...hono('4.13.0'), ...plugin({ peerDependencies: { hono: '>=4' }, exports: { import: './index.js', types: './x.d.ts' } }, "export * from './lib'"), 'node_modules/plug/lib/index.js': "import { serveStatic } from 'hono/bun'" })
  assert.deepStrictEqual(got(dir), ['package.json:3:error:dependency-breaks'])
})

test('peer range that excludes v5: warning on v4, error on v5, with or without real breakage', () => {
  const p = (js) => ({ ...root, ...plugin({ peerDependencies: { hono: '^4.0.0' } }, js) })
  const clean = project({ ...p("import 'hono'"), ...hono('4.13.0') })
  assert.match(run(clean).findings[0].message, /uses nothing that v5 removed.*"overrides"/)
  assert.deepStrictEqual(got(project({ ...p("import 'hono'"), ...hono('5.0.3') })), ['package.json:3:error:peer-excludes-v5'])
  assert.match(run(project({ ...p("import { checkOptionalParameter } from 'hono/utils/url'"), ...hono('4.13.0') })).findings[0].message, /would not load anyway/)
})

test('a package with its own hono@4 dependency is fine, and so is one that supports both', () => {
  const dir = project({ ...root, ...hono('5.0.3'), ...plugin({ dependencies: { hono: '^4.0.0' } }, "import 'hono/bun'"), ...plugin({ peerDependencies: { hono: '^4 || ^5.0.0-0' } }, "import 'hono'", 'ok') })
  assert.deepStrictEqual(got(dir), [])
})

test('tsconfig and Node version files', () => {
  const dir = project({ 'package.json': {}, 'tsconfig.json': '{\n  // "moduleResolution": "node"\n  "compilerOptions": {\n    "moduleResolution": "Node"\n  }\n}', '.nvmrc': 'v20\n' })
  assert.deepStrictEqual(got(dir), ['.nvmrc:1:error:node-version', 'tsconfig.json:4:error:module-resolution'])
  for (const v of ['22', '22.12.0', 'lts/*', '24']) assert.deepStrictEqual(got(project({ '.nvmrc': v })), [])
  assert.deepStrictEqual(got(project({ '.nvmrc': '22.11.0' })), ['.nvmrc:1:error:node-version'])
})

test('engines.node warns when a range still allows an older release', () => {
  for (const node of ['>=20', '^18 || >=22.12', '22.11.0', '20 - 24', '*']) {
    assert.deepStrictEqual(got(project({ 'package.json': { engines: { node } } })), ['package.json:1:warning:node-version'], node)
  }
  for (const node of ['>=22.12', '>22.11', '24.x', '>22.11.0 <22.11.1', 'lts/*', 20]) {
    assert.deepStrictEqual(got(project({ 'package.json': { engines: { node } } })), [], String(node))
  }
})

test('numeric Node Docker images report the line in each Dockerfile', () => {
  const dir = project({
    Dockerfile: '# FROM node:18\nARG NODE_VERSION\nFROM --platform=$BUILDPLATFORM node:20-alpine AS build\nFROM node:24-slim\nFROM node:${NODE_VERSION}',
    'Dockerfile.dev': 'FROM node:latest\r\nFROM docker.io/library/node:22.11.1 AS dev\r\nFROM node:lts\r\nFROM node:22\r\nFROM ghcr.io/acme/node:20',
    'not-Dockerfile': 'FROM node:18',
  })
  assert.deepStrictEqual(got(dir), ['Dockerfile:3:error:node-version', 'Dockerfile.dev:2:error:node-version'])
})

test('CLI: formats, exit codes and --ignore', () => {
  const dir = project({ 'package.json': {}, 'src/a.ts': "import { serveStatic } from 'hono/bun'\n", 'src/b.ts': "import { setSignedCookie } from 'hono/cookie'\n" })
  const cli = (...a) => spawnSync(process.execPath, [BIN, '--root', dir, ...a], { encoding: 'utf8' })
  assert.strictEqual(cli().status, 1)
  assert.strictEqual(cli('--ignore', 'removed-entry').status, 0)
  assert.strictEqual(cli('--ignore=removed-entry', '--strict').status, 1)
  assert.match(cli('--format', 'github').stdout, /^::error file=src\/a\.ts,line=1,title=hono5-check removed-entry::/)
  assert.match(cli('--format', 'markdown').stdout, /\| error \| `src\/a\.ts:1` \|/)
  assert.strictEqual(JSON.parse(cli('--format', 'sarif').stdout).runs[0].results.length, 2)
  assert.strictEqual(JSON.parse(cli('src/b.ts', '--format', 'json').stdout).files, 1)
  for (const bad of [['--nope'], ['--format', 'xml'], ['--ignore'], ['nowhere']]) assert.strictEqual(cli(...bad).status, 2)
})

test('--rule runs only the rules asked for, and an unknown one lists the valid ids', () => {
  const dir = project({ 'package.json': {}, 'src/a.ts': "import { serveStatic } from 'hono/bun'\n", 'src/b.ts': "import { setSignedCookie } from 'hono/cookie'\n" })
  const rules = (...a) => run(dir, ...a).findings.map((x) => x.rule)
  assert.deepStrictEqual(rules({ rule: ['removed-entry'] }), ['removed-entry'])
  assert.deepStrictEqual(rules({ rule: ['removed-entry', 'signed-cookie'] }), ['removed-entry', 'signed-cookie'])
  assert.deepStrictEqual(rules({ rule: ['removed-entry'], ignore: ['removed-entry'] }), [])
  assert.deepStrictEqual(rules({ rule: [] }), rules())
  const cli = (...a) => spawnSync(process.execPath, [BIN, '--root', dir, ...a], { encoding: 'utf8' })
  assert.deepStrictEqual(JSON.parse(cli('--rule', 'signed-cookie', '--format', 'json').stdout).findings.map((x) => x.rule), ['signed-cookie'])
  assert.strictEqual(cli('--rule', 'signed-cookie').status, 0)
  assert.strictEqual(cli('--rule=signed-cookie', '--rule', 'removed-entry').status, 1)
  const bad = cli('--rule', 'nope')
  assert.strictEqual(bad.status, 2)
  assert.match(bad.stderr, /unknown rule nope/)
  for (const id of RULES) assert.ok(bad.stderr.includes(id), id)
  assert.strictEqual(cli('--rule').status, 2)
})

test('RULES lists every rule the README documents', () => {
  const readme = fs.readFileSync(path.join(__dirname, '../README.md'), 'utf8')
  const documented = [...readme.matchAll(/^\| (`[a-z0-9-]+`(?:, `[a-z0-9-]+`)*) \|/gm)].flatMap((m) => m[1].match(/[a-z0-9-]+/g))
  assert.deepStrictEqual([...RULES].sort(), [...new Set(documented)].sort())
})
