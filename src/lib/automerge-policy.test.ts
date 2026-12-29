import {
  checkManifest,
  classifyBump,
  diffLockfiles,
  evaluate,
  type LockEntry,
  type Lockfile,
  type PackageFacts,
  type PullRequestFacts,
} from './automerge-policy'

const NOW = new Date('2026-12-29T12:00:00Z')

function entry(name: string, version: string, extra: LockEntry = {}): LockEntry {
  return {
    version,
    resolved: `https://registry.npmjs.org/${name}/-/${name}-${version}.tgz`,
    integrity: `sha512-${name}-${version}`,
    ...extra,
  }
}

function lock(...entries: [string, LockEntry][]): Lockfile {
  return {
    lockfileVersion: 3,
    packages: Object.fromEntries(entries.map(([name, e]) => [`node_modules/${name}`, e])),
  }
}

const goodPr: PullRequestFacts = {
  author: 'dependabot[bot]',
  sameRepo: true,
  draft: false,
  mergeable: true,
  labels: ['dependencies'],
  commits: [{ author: 'dependabot[bot]', verified: true }],
  files: ['package-lock.json'],
  unresolvedThreads: 0,
  checks: [{ name: 'Test & Build', app: 'github-actions', conclusion: 'success' }],
}

const oldRelease: PackageFacts = {
  publishedAt: '2026-12-01T00:00:00Z',
  fixesAdvisory: false,
  introducesAdvisory: false,
}

function run(
  options: {
    pr?: Partial<PullRequestFacts>
    before?: Lockfile
    after?: Lockfile
    facts?: Partial<PackageFacts>
  } = {}
) {
  return evaluate({
    pr: { ...goodPr, ...options.pr },
    baseManifest: {},
    headManifest: {},
    baseLock: options.before ?? lock(['a', entry('a', '1.0.0')]),
    headLock: options.after ?? lock(['a', entry('a', '1.0.1')]),
    facts: () => ({ ...oldRelease, ...options.facts }),
    now: NOW,
  })
}

describe('classifyBump', () => {
  it.each([
    ['1.2.3', '1.2.4', 'patch'],
    ['1.2.3', '1.3.0', 'minor'],
    ['1.2.3', '2.0.0', 'major'],
    ['0.2.3', '0.2.4', 'patch'],
    ['0.2.3', '0.3.0', 'major'],
    ['1.2.3', '1.2.2', 'unsupported'],
    ['1.3.0', '1.2.9', 'unsupported'],
    ['1.2.3', '1.2.4-beta.1', 'unsupported'],
  ])('%s -> %s is %s', (from, to, expected) => {
    expect(classifyBump(from, to)).toBe(expected)
  })
})

describe('version rules', () => {
  const dev = { dev: true }

  it('allows an aged production patch', () => {
    expect(run()).toEqual({ eligible: true, security: false, reasons: [] })
  })

  it('allows a dev-only minor but not a production minor', () => {
    expect(
      run({
        before: lock(['a', entry('a', '1.0.0', dev)]),
        after: lock(['a', entry('a', '1.1.0', dev)]),
      }).eligible
    ).toBe(true)
    expect(run({ after: lock(['a', entry('a', '1.1.0')]) }).eligible).toBe(false)
  })

  it('blocks a major update even for dev packages', () => {
    expect(
      run({
        before: lock(['a', entry('a', '1.0.0', dev)]),
        after: lock(['a', entry('a', '2.0.0', dev)]),
      }).eligible
    ).toBe(false)
  })

  it('blocks a PR when only one of its updates breaks the rules', () => {
    expect(
      run({
        before: lock(['a', entry('a', '1.0.0')], ['b', entry('b', '1.0.0')]),
        after: lock(['a', entry('a', '1.0.1')], ['b', entry('b', '2.0.0')]),
      }).reasons
    ).toEqual(['b 1.0.0 -> 2.0.0: major update to a production package'])
  })
})

describe('release age', () => {
  const fresh = { publishedAt: '2026-12-28T00:00:00Z' }

  it('waits for fresh releases and unknown dates', () => {
    expect(run({ facts: fresh }).eligible).toBe(false)
    expect(run({ facts: { publishedAt: null } }).eligible).toBe(false)
  })

  it('skips the wait for security fixes, but not the version rules', () => {
    const facts = { ...fresh, fixesAdvisory: true }
    expect(run({ facts })).toEqual({ eligible: true, security: true, reasons: [] })
    expect(run({ facts, after: lock(['a', entry('a', '2.0.0')]) }).eligible).toBe(false)
  })

  it('blocks versions with a new advisory', () => {
    expect(run({ facts: { introducesAdvisory: true } }).eligible).toBe(false)
  })
})

describe('pull request rules', () => {
  it.each<[string, Partial<PullRequestFacts>]>([
    ['another author', { author: 'someone' }],
    ['a fork', { sameRepo: false }],
    ['an extra human commit', { commits: [...goodPr.commits, { author: 'someone', verified: true }] }],
    ['an unsigned commit', { commits: [{ author: 'dependabot[bot]', verified: false }] }],
    ['a draft', { draft: true }],
    ['the hold label', { labels: ['hold'] }],
    ['unknown mergeability', { mergeable: null }],
    ['unresolved comments', { unresolvedThreads: 1 }],
    ['a workflow file', { files: ['package-lock.json', '.github/workflows/ci.yml'] }],
    ['no CI result', { checks: [] }],
    ['a same-named check from another app', { checks: [{ ...goodPr.checks[0], app: 'other' }] }],
    ['another failing check', { checks: [...goodPr.checks, { name: 'x', app: 'y', conclusion: 'failure' }] }],
    ['a running check', { checks: [...goodPr.checks, { name: 'x', app: 'y', conclusion: null }] }],
  ])('blocks %s', (_label, pr) => {
    expect(run({ pr }).eligible).toBe(false)
  })
})

describe('diffLockfiles', () => {
  const base = lock(['a', entry('a', '1.0.0')])

  it('flags changed contents under the same version', () => {
    const { problems } = diffLockfiles(base, lock(['a', entry('a', '1.0.0', { integrity: 'other' })]))
    expect(problems).toHaveLength(1)
  })

  it('flags packages from outside the registry', () => {
    const outside = entry('a', '1.0.1', { resolved: 'https://example.com/a.tgz' })
    expect(diffLockfiles(base, lock(['a', outside])).problems).toHaveLength(1)
  })

  it('flags new install scripts', () => {
    const scripted = entry('a', '1.0.1', { hasInstallScript: true })
    expect(diffLockfiles(base, lock(['a', scripted])).problems).toEqual(['a adds an install script'])
  })

  it('flags a dev package becoming a production package', () => {
    const devBase = lock(['a', entry('a', '1.0.0', { dev: true })])
    expect(diffLockfiles(devBase, base).problems).toHaveLength(1)
  })

  it('accepts one version installed as both a dev and a production copy', () => {
    const both: Lockfile = {
      ...base,
      packages: {
        ...base.packages,
        'node_modules/b/node_modules/a': entry('a', '1.0.0', { dev: true }),
      },
    }
    expect(diffLockfiles(both, both)).toEqual({ changes: [], problems: [] })
  })

  it('treats a production upgrade to a version already used in dev as an upgrade', () => {
    const before: Lockfile = {
      ...base,
      packages: {
        ...base.packages,
        'node_modules/b/node_modules/a': entry('a', '1.0.1', { dev: true }),
      },
    }
    const after: Lockfile = {
      ...before,
      packages: { ...before.packages, 'node_modules/a': entry('a', '1.0.1') },
    }
    expect(diffLockfiles(before, after)).toEqual({
      changes: [{ name: 'a', from: '1.0.0', to: '1.0.1', dev: false }],
      problems: [],
    })
  })

  it('ignores a package that only moved within the tree', () => {
    const moved: Lockfile = {
      ...base,
      packages: { ...base.packages, 'node_modules/b/node_modules/a': entry('a', '1.0.0') },
    }
    expect(diffLockfiles(base, moved)).toEqual({ changes: [], problems: [] })
  })

  it('still reports an upgrade to a version already elsewhere in the tree', () => {
    const before: Lockfile = {
      ...base,
      packages: { ...base.packages, 'node_modules/b/node_modules/a': entry('a', '2.0.0') },
    }
    const after: Lockfile = {
      ...before,
      packages: { ...before.packages, 'node_modules/a': entry('a', '2.0.0') },
    }
    expect(diffLockfiles(before, after).changes).toEqual([
      { name: 'a', from: '1.0.0', to: '2.0.0', dev: false },
    ])
  })
})

describe('checkManifest', () => {
  const base = { scripts: { build: 'next build' }, dependencies: { a: '^1.0.0' } }

  it('allows a plain version change', () => {
    expect(checkManifest(base, { ...base, dependencies: { a: '^1.0.1' } })).toEqual([])
  })

  it.each([
    ['scripts', { ...base, scripts: { build: 'curl evil' } }],
    ['a new dependency', { ...base, dependencies: { a: '^1.0.0', b: '^1.0.0' } }],
    ['a git range', { ...base, dependencies: { a: 'github:x/a' } }],
  ])('blocks a change to %s', (_label, head) => {
    expect(checkManifest(base, head)).toHaveLength(1)
  })
})
