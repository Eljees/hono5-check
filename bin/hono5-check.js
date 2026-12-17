#!/usr/bin/env node
'use strict'
const path = require('path')
const { run, RULES } = require('../src/check')
const { DATA } = require('../src/rules')
const pkg = require('../package.json')

const HELP = `hono5-check [paths...] [options]

Finds what breaks when a project moves from Hono 4 to 5: installed packages
that import entries v5 removed or exclude it in their peer range, and the
lines of your code that use something removed or changed.

Options:
  --root <dir>       project root with package.json (default: .)
  --format <f>       text (default), json, github, markdown, sarif
  --ignore <x>       skip a package name or a rule (repeatable)
  --rule <id>        run only this rule (repeatable)
  --strict           exit 1 on warnings too
  -h, --help         this help

Exit code: 0 nothing broken, 1 errors found, 2 bad usage.
`
const FORMATS = ['text', 'json', 'github', 'markdown', 'sarif']

function parse (argv) {
  const o = { paths: [], ignore: [], rule: [], format: 'text', root: '.', strict: false }
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i]
    let inline = null
    const eq = a.startsWith('--') ? a.indexOf('=') : -1
    if (eq !== -1) { inline = a.slice(eq + 1); a = a.slice(0, eq) }
    const value = () => {
      const v = inline !== null ? inline : argv[++i]
      if (!v || (inline === null && v.startsWith('-'))) throw new Error(`${a} needs a value`)
      return v
    }
    if (a === '-h' || a === '--help') o.help = true
    else if (a === '--strict') o.strict = true
    else if (a === '--ignore') o.ignore.push(value())
    else if (a === '--rule') o.rule.push(value())
    else if (a === '--format') o.format = value()
    else if (a === '--root') o.root = value()
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`)
    else o.paths.push(a)
  }
  if (!FORMATS.includes(o.format)) throw new Error(`unknown format ${o.format}`)
  const unknown = o.rule.filter((r) => !RULES.includes(r))
  if (unknown.length) throw new Error(`unknown rule ${unknown.join(', ')}. Valid rules:\n  ${RULES.join('\n  ')}`)
  return o
}

const esc = (s) => String(s).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
const escProp = (s) => esc(s).replace(/:/g, '%3A').replace(/,/g, '%2C')
const md = (s) => String(s).replace(/\|/g, '\\|').replace(/</g, '&lt;')

function sarif (findings) {
  const level = { error: 'error', warning: 'warning', notice: 'note' }
  return {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [{
      tool: { driver: { name: 'hono5-check', version: pkg.version, informationUri: 'https://github.com/jesusborobia3/hono5-check', rules: [...new Set(findings.map((f) => f.rule))].map((id) => ({ id, helpUri: DATA.guide })) } },
      results: findings.map((f) => ({
        ruleId: f.rule,
        level: level[f.level],
        message: { text: f.message },
        locations: [{ physicalLocation: { artifactLocation: { uri: f.file.split('/').map(encodeURIComponent).join('/') }, region: { startLine: f.line } } }]
      }))
    }]
  }
}

function main () {
  let o
  try { o = parse(process.argv.slice(2)) } catch (e) { process.stderr.write(e.message + '\n'); return 2 }
  if (o.help) { process.stdout.write(HELP); return 0 }
  const res = run(path.resolve(o.root), o)
  if (res.missing.length) { process.stderr.write(`not found: ${res.missing.join(', ')}\n`); return 2 }
  const f = res.findings
  const n = (l) => f.filter((x) => x.level === l).length
  const total = `${n('error')} errors, ${n('warning')} warnings, ${n('notice')} notices`
  const out = (s) => process.stdout.write(s + '\n')
  if (o.format === 'json') out(JSON.stringify(res, null, 2))
  else if (o.format === 'sarif') out(JSON.stringify(sarif(f), null, 2))
  else if (o.format === 'github') {
    for (const x of f) out(`::${x.level} file=${escProp(x.file)},line=${x.line},title=${escProp('hono5-check ' + x.rule)}::${esc(x.message)}`)
    out(`hono5-check: ${total}`)
  } else if (o.format === 'markdown') {
    out('### hono5-check\n')
    if (f.length) {
      out('| Level | Where | Rule | What |\n|---|---|---|---|')
      for (const x of f) out(`| ${x.level} | \`${x.file}:${x.line}\` | ${x.rule} | ${md(x.message)} |`)
    } else out('Nothing found that breaks with Hono 5.')
    out(`\n${total}. [Migration guide](${DATA.guide})`)
  } else {
    for (const x of f) out(`${x.file}:${x.line}  ${x.level}  ${x.rule}\n    ${x.message}`)
    const deps = res.packages ? `${res.checked} of ${res.packages} installed packages use hono${res.hono ? ` (you have ${res.hono})` : ''}` : 'no node_modules: install first to check your dependencies'
    out(`${f.length ? '\n' : ''}${total}; ${res.files} source files; ${deps}`)
  }
  return n('error') || (o.strict && n('warning')) ? 1 : 0
}

process.exitCode = main()
