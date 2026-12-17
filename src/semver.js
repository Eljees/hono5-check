'use strict'
// Minimal semver range matcher for release versions (no dependencies).
// Covers the range syntax that Hono packages use on npm:
// '5.x', '^5.0.0', '>=4', '4.x || 5.x', '~5.1.0', '>=4 <6', '4 - 5', '*'.

function parseVersion (v) {
  const m = String(v).trim().replace(/^[=v]+/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/)
  if (!m) return null
  return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] || null }
}

function cmp (a, b) {
  if (a.major !== b.major) return a.major - b.major
  if (a.minor !== b.minor) return a.minor - b.minor
  if (a.patch !== b.patch) return a.patch - b.patch
  if (a.pre && !b.pre) return -1
  if (!a.pre && b.pre) return 1
  if (a.pre && b.pre) return a.pre < b.pre ? -1 : a.pre > b.pre ? 1 : 0
  return 0
}

const isX = (p) => p === undefined || p === '' || p === 'x' || p === 'X' || p === '*'

function partial (s) {
  const parts = s.replace(/^[=v]+/, '').split('-')[0].split('.')
  const [M, m, p] = parts
  if (isX(M)) return { M: null }
  if (!/^\d+$/.test(M)) throw new Error('bad version: ' + s)
  return {
    M: +M,
    m: isX(m) ? null : +m,
    p: isX(p) ? null : +p
  }
}

const V = (M, m = 0, p = 0) => ({ major: M, minor: m, patch: p, pre: null })

// Returns a list of [op, version] comparators (AND).
function desugar (tok) {
  const m = tok.match(/^(\^|~>?|>=|<=|>|<|=)?\s*(.+)$/)
  const op = m[1] || ''
  const x = partial(m[2])
  if (x.M === null) return [] // any
  const { M, m: mi, p } = x
  switch (op) {
    case '^':
      if (M > 0 || mi === null) return [['>=', V(M, mi || 0, p || 0)], ['<', V(M + 1)]]
      if (mi > 0 || p === null) return [['>=', V(0, mi, p || 0)], ['<', V(0, mi + 1)]]
      return [['>=', V(0, 0, p)], ['<', V(0, 0, p + 1)]]
    case '~': case '~>':
      if (mi === null) return [['>=', V(M)], ['<', V(M + 1)]]
      return [['>=', V(M, mi, p || 0)], ['<', V(M, mi + 1)]]
    case '>=': return [['>=', V(M, mi || 0, p || 0)]]
    case '<': return [['<', V(M, mi || 0, p || 0)]]
    case '>':
      if (mi === null) return [['>=', V(M + 1)]]
      if (p === null) return [['>=', V(M, mi + 1)]]
      return [['>', V(M, mi, p)]]
    case '<=':
      if (mi === null) return [['<', V(M + 1)]]
      if (p === null) return [['<', V(M, mi + 1)]]
      return [['<=', V(M, mi, p)]]
    default:
      if (mi === null) return [['>=', V(M)], ['<', V(M + 1)]]
      if (p === null) return [['>=', V(M, mi)], ['<', V(M, mi + 1)]]
      return [['=', V(M, mi, p)]]
  }
}

function parseRange (range) {
  return String(range).split('||').map((set) => {
    set = set.trim()
    const hy = set.match(/^(\S+)\s+-\s+(\S+)$/)
    if (hy) return [...desugar('>=' + hy[1]), ...desugar('<=' + hy[2])]
    const toks = set.replace(/(\^|~>?|>=|<=|>|<|=)\s+/g, '$1').split(/\s+/).filter(Boolean)
    return toks.flatMap(desugar)
  })
}

function test1 ([op, v], ver) {
  const c = cmp(ver, v)
  return op === '>=' ? c >= 0 : op === '>' ? c > 0 : op === '<' ? c < 0 : op === '<=' ? c <= 0 : c === 0
}

function satisfies (version, range) {
  const ver = typeof version === 'string' ? parseVersion(version) : version
  if (!ver) throw new Error('bad version: ' + version)
  return parseRange(range).some((set) => set.every((c) => test1(c, ver)))
}

function validRange (range) {
  try { parseRange(range); return /\d|\*|^x$/i.test(String(range)) } catch { return false }
}

// Find a stable release below the floor without guessing a sample version.
function allowsBelow (range, floor) {
  if (typeof range !== 'string' || !range.trim()) return false
  const limit = parseVersion(floor)
  if (!limit) return false
  // The range parser handles release versions, not aliases or prereleases.
  const part = String.raw`(?:0|[1-9]\d*|[xX*])`
  const release = String.raw`v?${part}(?:\.${part}){0,2}`
  const comparator = String.raw`(?:(?:\^|~>?|[<>]=?|=)\s*)?${release}`
  const setPattern = new RegExp(String.raw`^(?:${release}\s+-\s+${release}|${comparator}(?:\s+${comparator})*)$`)
  if (!range.split('||').every((set) => setPattern.test(set.trim()))) return false

  return parseRange(range).some((set) => {
    let lowest = V(0)
    for (const [op, version] of set) {
      if (op !== '>' && op !== '>=' && op !== '=') continue
      const bound = op === '>' ? V(version.major, version.minor, version.patch + 1) : version
      if (cmp(bound, lowest) > 0) lowest = bound
    }
    return cmp(lowest, limit) < 0 && set.every((c) => test1(c, lowest))
  })
}

module.exports = { satisfies, parseVersion, validRange, cmp, allowsBelow }
