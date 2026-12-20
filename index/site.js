#!/usr/bin/env node
'use strict'
// Builds the static site from data/index.json and data/events.json:
//   index.html (table with filters and one #<package> anchor per row), feed.xml, index.json, events.json
// Usage: node index/site.js [dataDir] [outDir]
const fs = require('fs')
const path = require('path')
const { SITE, anchor } = require('../src/anchor')
const { LABEL: RULE } = require('../src/check')
const { DATA } = require('../src/rules')

const REPO = 'https://github.com/jesusborobia3/hono5-check'
const ORDER = ['breaks', 'partial', 'excluded-breaks', 'excluded-partial', 'excluded', 'clean', 'own-copy', 'unclear']
const LABEL = {
  breaks: 'Accepts v5, fails to load',
  partial: 'Accepts v5, part of it breaks',
  'excluded-breaks': 'Excludes v5, fails to load',
  'excluded-partial': 'Excludes v5, part of it breaks',
  excluded: 'Only the range excludes v5',
  clean: 'Nothing found',
  'own-copy': 'Own copy of v4',
  unclear: 'Unclear'
}
const HELP = {
  breaks: 'npm installs it with v5 without a warning, and importing it throws',
  partial: 'npm installs it with v5 without a warning, but a subpath fails or something changes in silence',
  'excluded-breaks': 'npm stops with ERESOLVE, and importing it throws even if you override the range',
  'excluded-partial': 'npm stops with ERESOLVE; if you override the range, a subpath fails or something changes in silence',
  excluded: 'npm stops with ERESOLVE, but none of our rules fires in its code, so an override is worth trying',
  clean: 'its range accepts v5 and none of our rules fires in its code; it was not run with v5',
  'own-copy': 'hono is its own dependency and stops at v4: npm gives it a private copy and nothing breaks',
  unclear: 'the range is a tag such as "latest", so it says nothing about v5'
}
const ATTENTION = ORDER.slice(0, 5)

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
const label = (v) => LABEL[v] || v
function fmt (n) {
  n = Number(n) || 0
  return n >= 1e6 ? (n / 1e6).toFixed(1) + ' M' : n >= 1e4 ? Math.round(n / 1e3) + ' k' : n >= 1e3 ? (n / 1e3).toFixed(1) + ' k' : String(n)
}

function uses (p) {
  const list = (p.uses || []).filter((u) => u.level !== 'notice')
  if (!list.length) return '<span class="muted">—</span>'
  return list.map((u) => {
    const what = u.entry ? `imports hono/${u.entry}` : RULE[u.rule] || u.rule
    const url = `https://unpkg.com/${p.name}@${p.version}/${u.file.split('/').map(encodeURIComponent).join('/')}`
    return `${esc(what)} <small>(<a href="${esc(url)}">${esc(u.file)}:${esc(u.line)}</a>)</small>`
  }).join('<br>')
}

function row (p) {
  const id = anchor(p.name)
  return `<tr id="${esc(id)}" data-v="${esc(p.verdict)}" data-name="${esc(p.name.toLowerCase())}">
<td><a href="#${esc(id)}">#</a> <a href="https://www.npmjs.com/package/${esc(p.name)}">${esc(p.name)}</a> <small>${esc(p.version)}</small>${p.deprecated ? ' <small class="muted">deprecated on npm</small>' : ''}</td>
<td class="n">${esc(fmt(p.weekly))}</td>
<td><span class="st ${esc(p.verdict)}" title="${esc(HELP[p.verdict])}">${esc(label(p.verdict))}</span></td>
<td><code>${esc(p.range)}</code><br><small>${esc(p.kind)}</small></td>
<td>${uses(p)}</td>
</tr>`
}

function html (idx, events) {
  const pkgs = [...idx.packages].sort((a, b) => b.weekly - a.weekly || a.name.localeCompare(b.name))
  const by = (...vs) => pkgs.filter((p) => vs.includes(p.verdict))
  const sum = (l) => esc(fmt(l.reduce((n, p) => n + (p.weekly || 0), 0)))
  const button = (f, text, n) => `<button data-f="${f}">${esc(text)} (${n})</button>`
  const buttons = [button('attention', 'Needs attention', by(...ATTENTION).length), ...ORDER.map((v) => button(v, LABEL[v], by(v).length)), button('all', 'All', pkgs.length)].join(' ')
  const recent = (events || []).slice(0, 10).map((e) => `<li>${esc(e.date.slice(0, 10))} <a href="#${esc(anchor(e.name))}">${esc(e.name)}</a> ${esc(e.version)}: ${esc(label(e.from))} → ${esc(label(e.to))}</li>`).join('')
  const only = by('excluded')
  const code = by('breaks', 'partial', 'excluded-breaks', 'excluded-partial')
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hono 5 package index: which npm packages work with Hono 5</title>
<meta name="description" content="${pkgs.length} npm packages that depend on Hono, with the range they declare and what their published code uses that Hono 5 removed or changed.">
<link rel="alternate" type="application/rss+xml" title="Hono 5 package index: changes" href="feed.xml">
<style>
body{font:15px/1.45 system-ui,sans-serif;max-width:1150px;margin:2em auto;padding:0 1em;color:#222}
table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #ddd;padding:.4em;vertical-align:top;text-align:left;overflow-wrap:anywhere}td.n{text-align:right;white-space:nowrap}
.st{padding:.1em .4em;border-radius:3px;background:#eee}.breaks,.excluded-breaks{background:#f7c6c6}.partial,.excluded-partial{background:#fbe3c0}.excluded{background:#f5efc0}.own-copy{background:#d6e6fb}.clean{background:#d9f2d9}
.muted{color:#777}button{margin:.1em;cursor:pointer}button.on{font-weight:bold}tr:target{outline:2px solid #36c}input{padding:.3em}code{font-size:90%}
/* phones: one card per row instead of a table wider than the screen */
@media (max-width:700px){thead{display:none}table,tbody,tr,td{display:block}tr[hidden]{display:none}tr{border-bottom:1px solid #8886;padding:.6em 0}td,td.n,td.num{border:0;padding:.1em 0;text-align:left;overflow-wrap:anywhere}td:empty{display:none}td:nth-child(2):not(:empty)::before{content:"Weekly downloads: ";font-size:85%;opacity:.7}td:nth-child(4):not(:empty)::before{content:"hono range: ";font-size:85%;opacity:.7}td:nth-child(5):not(:empty)::before{content:"Uses: ";font-size:85%;opacity:.7}}
</style></head><body>
<h1>Hono 5 package index</h1>
<p>What happens to ${pkgs.length} npm packages that depend on <code>hono</code> when your app moves from v4 to v5
(<a href="${esc(DATA.guide)}">migration guide</a>). Rebuilt every Wednesday; last run ${esc(idx.generated.slice(0, 10))}, against <code>hono</code> ${esc(idx.target)}.</p>
<p><b>${only.length}</b> packages (${sum(only)} downloads a week) are held back only by their peer range: none of our rules fires in their code.
If there is no newer release, try <code>"overrides": { "&lt;package&gt;": { "hono": "$hono" } }</code>.
<b>${code.length}</b> (${sum(code)}) use something that v5 removed or changed, and <b>${by('breaks', 'partial').length}</b> of those accept v5 in their range, so npm does not warn you.</p>
<p><small>Verdicts come from the declared range and a static read of the published files. Nothing is run, so "nothing found" is not a test with v5.
Check your own project: <code>npx github:jesusborobia3/hono5-check</code> or the <a href="${REPO}#github-action">GitHub Action</a>.
Wrong row? <a href="${REPO}/issues">Open an issue</a>. · <a href="feed.xml">RSS of changes</a> · <a href="index.json">JSON</a></small></p>
${recent ? `<h2>Recent changes</h2><ul>${recent}</ul>` : ''}
<p>${buttons} <input id="q" type="search" placeholder="Filter by name" aria-label="Filter by name"> <span id="n" class="muted" aria-live="polite"></span></p>
<table><thead><tr><th>Package</th><th>Weekly</th><th>With Hono 5</th><th>hono range</th><th>What it uses</th></tr></thead>
<tbody>
${pkgs.map(row).join('\n')}
</tbody></table>
<script>
(function(){var A=${JSON.stringify(ATTENTION)},f='attention',q=document.getElementById('q'),n=document.getElementById('n'),rows=[].slice.call(document.querySelectorAll('tbody tr')),bs=[].slice.call(document.querySelectorAll('button[data-f]'));
function apply(){var t=q.value.trim().toLowerCase(),c=0;rows.forEach(function(r){var v=r.dataset.v,ok=(f==='all'||v===f||(f==='attention'&&A.indexOf(v)>=0))&&(!t||r.dataset.name.indexOf(t)>=0);r.hidden=!ok;if(ok)c++;});bs.forEach(function(b){b.className=b.dataset.f===f?'on':'';});n.textContent=c+' shown';}
function fromHash(){var h='';try{h=decodeURIComponent(location.hash.slice(1));}catch(e){}if(!h)return;if(document.getElementById(h)){f='all';q.value='';apply();document.getElementById(h).scrollIntoView();}else{n.textContent='"'+h+'" is not in the index';}}
bs.forEach(function(b){b.onclick=function(){f=b.dataset.f;apply();};});q.oninput=function(){if(q.value&&f==='attention')f='all';apply();};window.addEventListener('hashchange',fromHash);apply();fromHash();})();
</script>
</body></html>
`
}

function rss (events, idx) {
  const items = (events || []).slice(0, 50).map((e) => {
    const what = `${label(e.from)} → ${label(e.to)}${e.prevVersion && e.prevVersion !== e.version ? ` (${e.prevVersion} → ${e.version})` : ''}`
    return `<item><title>${esc(`${e.name}: ${what}`)}</title><link>${esc(SITE + '#' + anchor(e.name))}</link><guid isPermaLink="false">${esc(`${e.name}@${e.version}:${e.to}:${e.date}`)}</guid><pubDate>${new Date(e.date).toUTCString()}</pubDate></item>`
  }).join('\n')
  return `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0"><channel>
<title>Hono 5 package index: changes</title>
<link>${SITE}</link>
<description>npm packages whose Hono 5 verdict changed between weekly runs. Last run ${esc(idx.generated.slice(0, 10))}.</description>
${items}
</channel></rss>
`
}

const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')) } catch { return d } }

function build (dataDir, outDir) {
  const idx = JSON.parse(fs.readFileSync(path.join(dataDir, 'index.json'), 'utf8'))
  const events = readJSON(path.join(dataDir, 'events.json'), [])
  fs.mkdirSync(outDir, { recursive: true })
  const write = (f, s) => fs.writeFileSync(path.join(outDir, f), s)
  write('index.html', html(idx, events))
  write('feed.xml', rss(events, idx))
  write('index.json', JSON.stringify(idx))
  write('events.json', JSON.stringify(events))
  write('.nojekyll', '')
  return { packages: idx.packages.length, events: events.length }
}

if (require.main === module) {
  const root = path.join(__dirname, '..')
  const [dataDir = path.join(root, 'data'), outDir = path.join(root, 'site')] = process.argv.slice(2)
  console.log(build(dataDir, outDir))
}
module.exports = { build, html, rss, ORDER, LABEL, HELP }
