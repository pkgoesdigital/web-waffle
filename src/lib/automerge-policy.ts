export const COOLDOWN_DAYS = 7
export const REQUIRED_CHECK = 'Test & Build'
export const HOLD_LABEL = 'hold'

const DEPENDABOT = 'dependabot[bot]'
const ALLOWED_FILES = ['package.json', 'package-lock.json']
const REGISTRY = 'https://registry.npmjs.org/'
const PASSING_CONCLUSIONS = ['success', 'neutral', 'skipped']
const DAY_MS = 86_400_000

export interface LockEntry {
  name?: string
  version?: string
  resolved?: string
  integrity?: string
  dev?: boolean
  link?: boolean
  hasInstallScript?: boolean
}

export interface Lockfile {
  lockfileVersion?: number
  packages: Record<string, LockEntry>
}

export type Manifest = Record<string, unknown>

export interface PackageChange {
  name: string
  from: string | null
  to: string
  dev: boolean
}

export type Bump = 'patch' | 'minor' | 'major' | 'unsupported'

export interface PullRequestFacts {
  author: string
  sameRepo: boolean
  draft: boolean
  mergeable: boolean | null
  labels: string[]
  commits: { author: string | null; verified: boolean }[]
  files: string[]
  unresolvedThreads: number
  checks: { name: string; app: string; conclusion: string | null }[]
}

export interface PackageFacts {
  publishedAt: string | null
  fixesAdvisory: boolean
  introducesAdvisory: boolean
}

export interface Verdict {
  eligible: boolean
  security: boolean
  reasons: string[]
}

export function classifyBump(from: string, to: string): Bump {
  const pattern = /^(\d+)\.(\d+)\.(\d+)$/
  const a = pattern.exec(from)?.slice(1).map(Number)
  const b = pattern.exec(to)?.slice(1).map(Number)
  if (!a || !b) return 'unsupported'
  if (b[0] !== a[0]) return b[0] > a[0] ? 'major' : 'unsupported'
  // Below 1.0 a minor release may break compatibility.
  if (b[1] !== a[1]) return b[1] < a[1] ? 'unsupported' : a[0] === 0 ? 'major' : 'minor'
  return b[2] > a[2] ? 'patch' : 'unsupported'
}

function packageName(path: string, entry: LockEntry): string {
  return entry.name ?? path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length)
}

export function diffLockfiles(
  base: Lockfile,
  head: Lockfile
): { changes: PackageChange[]; problems: string[] } {
  const changes = new Map<string, PackageChange>()
  const problems: string[] = []

  if (base.lockfileVersion !== head.lockfileVersion) problems.push('lockfile format changed')

  const known = new Map<string, LockEntry>()
  const inProduction = new Set<string>()
  for (const [path, entry] of Object.entries(base.packages)) {
    if (!path) continue
    const id = `${packageName(path, entry)}@${entry.version}`
    known.set(id, entry)
    if (!entry.dev) inProduction.add(id)
  }

  for (const [path, entry] of Object.entries(head.packages)) {
    if (!path) continue
    const name = packageName(path, entry)
    const before = base.packages[path]
    const id = `${name}@${entry.version}`
    const same = known.get(id)

    if (same) {
      if (same.integrity !== entry.integrity || same.resolved !== entry.resolved) {
        problems.push(`${name}@${entry.version} has different contents under the same version`)
      }
      const wasProduction = before && packageName(path, before) === name && !before.dev
      if (!entry.dev && !wasProduction && !inProduction.has(id)) problems.push(`${name} moved from dev-only to production`)
      if (!before || before.version === entry.version) continue
    }

    if (!entry.version || entry.link || !entry.integrity || !entry.resolved?.startsWith(REGISTRY)) {
      problems.push(`${name} does not come from the npm registry`)
      continue
    }
    if (entry.hasInstallScript && !before?.hasInstallScript) {
      problems.push(`${name} adds an install script`)
    }

    const from = before && packageName(path, before) === name ? (before.version ?? null) : null
    const dev = entry.dev === true && (!before || before.dev === true)
    changes.set(`${name}:${from}:${entry.version}:${dev}`, { name, from, to: entry.version, dev })
  }

  return { changes: [...changes.values()], problems }
}

export function checkManifest(base: Manifest, head: Manifest): string[] {
  const problems: string[] = []
  const groups = ['dependencies', 'devDependencies']

  for (const key of new Set([...Object.keys(base), ...Object.keys(head)])) {
    if (!groups.includes(key)) {
      if (JSON.stringify(base[key]) !== JSON.stringify(head[key])) {
        problems.push(`package.json "${key}" changed`)
      }
      continue
    }
    const before = (base[key] ?? {}) as Record<string, string>
    const after = (head[key] ?? {}) as Record<string, string>
    for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (before[name] === after[name]) continue
      if (!before[name] || !after[name]) problems.push(`${name} was added to or removed from ${key}`)
      else if (!/^[\^~]?\d+\.\d+\.\d+$/.test(after[name])) {
        problems.push(`${name} uses an unusual version range`)
      }
    }
  }
  return problems
}

export function checkPullRequest(pr: PullRequestFacts): string[] {
  const reasons: string[] = []
  if (pr.author !== DEPENDABOT || !pr.sameRepo) reasons.push('not opened by Dependabot in this repo')
  if (pr.commits.length === 0 || pr.commits.some((c) => c.author !== DEPENDABOT || !c.verified)) {
    reasons.push('has commits that are not signed Dependabot commits')
  }
  if (pr.draft) reasons.push('is a draft')
  if (pr.labels.includes(HOLD_LABEL)) reasons.push(`has the "${HOLD_LABEL}" label`)
  if (pr.mergeable !== true) reasons.push('is not cleanly mergeable')
  if (pr.unresolvedThreads > 0) reasons.push('has unresolved review comments')
  if (pr.files.length === 0 || pr.files.some((f) => !ALLOWED_FILES.includes(f))) {
    reasons.push('touches more than package.json and package-lock.json')
  }
  const passed = pr.checks.some(
    (c) => c.name === REQUIRED_CHECK && c.app === 'github-actions' && c.conclusion === 'success'
  )
  if (!passed) reasons.push(`"${REQUIRED_CHECK}" has not passed`)
  for (const check of pr.checks) {
    if (!PASSING_CONCLUSIONS.includes(check.conclusion ?? '')) {
      reasons.push(`check "${check.name}" is ${check.conclusion ?? 'still running'}`)
    }
  }
  return reasons
}

export function checkChange(change: PackageChange, facts: PackageFacts, now: Date): string[] {
  const label = `${change.name} ${change.from ?? '(new)'} -> ${change.to}`
  const reasons: string[] = []

  if (change.from === null) {
    if (!change.dev) reasons.push(`${label}: new production package`)
  } else {
    const bump = classifyBump(change.from, change.to)
    if (bump !== 'patch' && !(bump === 'minor' && change.dev)) {
      reasons.push(`${label}: ${bump} update to a ${change.dev ? 'dev' : 'production'} package`)
    }
  }

  if (facts.introducesAdvisory) reasons.push(`${label}: new version has a known vulnerability`)

  if (!facts.fixesAdvisory) {
    const published = Date.parse(facts.publishedAt ?? '')
    if (Number.isNaN(published)) reasons.push(`${label}: release date unknown`)
    else if (now.getTime() - published < COOLDOWN_DAYS * DAY_MS) {
      reasons.push(`${label}: released less than ${COOLDOWN_DAYS} days ago`)
    }
  }
  return reasons
}

export function evaluate(input: {
  pr: PullRequestFacts
  baseManifest: Manifest
  headManifest: Manifest
  baseLock: Lockfile
  headLock: Lockfile
  facts: (change: PackageChange) => PackageFacts
  now: Date
}): Verdict {
  const { changes, problems } = diffLockfiles(input.baseLock, input.headLock)
  const reasons = [
    ...checkPullRequest(input.pr),
    ...checkManifest(input.baseManifest, input.headManifest),
    ...problems,
  ]
  if (changes.length === 0) reasons.push('changes no package versions')
  for (const change of changes) reasons.push(...checkChange(change, input.facts(change), input.now))

  return {
    eligible: reasons.length === 0,
    security: changes.some((change) => input.facts(change).fixesAdvisory),
    reasons,
  }
}
