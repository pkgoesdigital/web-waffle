// Decides which Dependabot PR may merge, and merges it. Used only by
// .github/workflows/site-agent.yml. The rules live in
// src/lib/automerge-policy.ts, covered by automerge-policy.test.ts.
//   node scripts/automerge.ts pick
//   node scripts/automerge.ts merge <pr> <head sha> <base sha>
import { appendFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  diffLockfiles,
  evaluate,
  type Lockfile,
  type Manifest,
  type PackageChange,
  type PackageFacts,
  type Verdict,
} from '../src/lib/automerge-policy.ts'
import { github, repo } from './github-api.ts'

interface PullRequest {
  number: number
  title: string
  draft: boolean
  mergeable: boolean | null
  user: { login: string }
  labels: { name: string }[]
  head: { sha: string; repo: { full_name: string } | null }
}

type Advisories = Record<string, { id: number }[]>

const [command, ...args] = process.argv.slice(2)

function output(file: string | undefined, text: string) {
  if (file) appendFileSync(file, `${text}\n`)
}

async function readJson<T>(path: string, ref: string): Promise<T> {
  return github<T>(`/repos/${repo}/contents/${path}?ref=${ref}`, { raw: true })
}

async function npm<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`https://registry.npmjs.org/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })
  if (!response.ok) throw new Error(`npm registry ${path}: ${response.status}`)
  return (await response.json()) as T
}

async function advisoryIds(name: string, version: string): Promise<number[]> {
  const found = await npm<Advisories>('-/npm/v1/security/advisories/bulk', { [name]: [version] })
  return (found[name] ?? []).map((advisory) => advisory.id)
}

async function packageFacts(change: PackageChange): Promise<PackageFacts> {
  const [doc, before, after] = await Promise.all([
    npm<{ time?: Record<string, string> }>(change.name.replace('/', '%2F')),
    change.from ? advisoryIds(change.name, change.from) : ([] as number[]),
    advisoryIds(change.name, change.to),
  ])
  return {
    publishedAt: doc.time?.[change.to] ?? null,
    fixesAdvisory: before.some((id) => !after.includes(id)),
    introducesAdvisory: after.some((id) => !before.includes(id)),
  }
}

async function unresolvedThreads(number: number): Promise<number> {
  const [owner, name] = repo.split('/')
  const result = await github<{
    data: {
      repository: { pullRequest: { reviewThreads: { nodes: { isResolved: boolean }[] } } }
    }
  }>('/graphql', {
    method: 'POST',
    body: {
      query: `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){
        pullRequest(number:$number){reviewThreads(first:100){nodes{isResolved}}}}}`,
      variables: { owner, name, number },
    },
  })
  return result.data.repository.pullRequest.reviewThreads.nodes.filter((t) => !t.isResolved).length
}

async function judge(number: number): Promise<{ pr: PullRequest; verdict: Verdict }> {
  let pr = await github<PullRequest>(`/repos/${repo}/pulls/${number}`)
  // GitHub works out mergeability on demand and returns null until it's done.
  for (let attempt = 0; pr.mergeable === null && attempt < 5; attempt++) {
    await sleep(3_000)
    pr = await github<PullRequest>(`/repos/${repo}/pulls/${number}`)
  }
  const [comparison, commits, files, checks, threads] = await Promise.all([
    github<{ merge_base_commit: { sha: string } }>(`/repos/${repo}/compare/master...${pr.head.sha}`),
    github<{ author: { login: string } | null; commit: { verification: { verified: boolean } } }[]>(
      `/repos/${repo}/pulls/${number}/commits?per_page=100`
    ),
    github<{ filename: string }[]>(`/repos/${repo}/pulls/${number}/files?per_page=100`),
    github<{ check_runs: { name: string; conclusion: string | null; app: { slug: string } }[] }>(
      `/repos/${repo}/commits/${pr.head.sha}/check-runs?per_page=100`
    ),
    unresolvedThreads(number),
  ])

  const base = comparison.merge_base_commit.sha
  const [baseManifest, headManifest, baseLock, headLock] = await Promise.all([
    readJson<Manifest>('package.json', base),
    readJson<Manifest>('package.json', pr.head.sha),
    readJson<Lockfile>('package-lock.json', base),
    readJson<Lockfile>('package-lock.json', pr.head.sha),
  ])

  const facts = new Map<string, PackageFacts>()
  const key = (change: PackageChange) => `${change.name}:${change.from}:${change.to}`
  for (const change of diffLockfiles(baseLock, headLock).changes) {
    facts.set(key(change), await packageFacts(change))
  }

  const verdict = evaluate({
    pr: {
      author: pr.user.login,
      sameRepo: pr.head.repo?.full_name === repo,
      draft: pr.draft,
      mergeable: pr.mergeable,
      labels: pr.labels.map((label) => label.name),
      commits: commits.map((c) => ({
        author: c.author?.login ?? null,
        verified: c.commit.verification.verified,
      })),
      files: files.map((file) => file.filename),
      unresolvedThreads: threads,
      checks: checks.check_runs.map((c) => ({
        name: c.name,
        app: c.app.slug,
        conclusion: c.conclusion,
      })),
    },
    baseManifest,
    headManifest,
    baseLock,
    headLock,
    facts: (change) => facts.get(key(change))!,
    now: new Date(),
  })
  return { pr, verdict }
}

async function masterSha(): Promise<string> {
  return (await github<{ sha: string }>(`/repos/${repo}/commits/master`)).sha
}

async function pick() {
  const base = await masterSha()
  const open = await github<PullRequest[]>(`/repos/${repo}/pulls?state=open&base=master&per_page=100`)
  const results = []
  for (const { number, user } of open) {
    if (user.login === 'dependabot[bot]') results.push(await judge(number))
  }
  results.sort(
    (a, b) => Number(b.verdict.security) - Number(a.verdict.security) || a.pr.number - b.pr.number
  )

  for (const { pr, verdict } of results) {
    const state = verdict.eligible ? 'may auto-merge' : 'waits for Paula'
    const line = `- #${pr.number} ${state}${verdict.security ? ' (security fix)' : ''}: ${pr.title}`
    const report = [line, ...verdict.reasons.map((reason) => `  - ${reason}`)].join('\n')
    console.log(report)
    output(process.env.GITHUB_STEP_SUMMARY, report)
  }

  const next = results.find(({ verdict }) => verdict.eligible)
  if (!next) {
    console.log('Nothing to merge today.')
    return
  }
  console.log(`Next up: #${next.pr.number}`)
  output(
    process.env.GITHUB_OUTPUT,
    `pr=${next.pr.number}\nhead=${next.pr.head.sha}\nbase=${base}`
  )
}

async function merge(number: number, head: string, base: string) {
  if ((await masterSha()) !== base) throw new Error('master moved since the tests ran')
  const { pr, verdict } = await judge(number)
  if (pr.head.sha !== head) throw new Error('the PR changed since the tests ran')
  if (!verdict.eligible) throw new Error(`no longer eligible: ${verdict.reasons.join('; ')}`)

  const { sha } = await github<{ sha: string }>(`/repos/${repo}/pulls/${number}/merge`, {
    method: 'PUT',
    body: { sha: head, merge_method: 'squash' },
  })
  console.log(`Merged #${number} as ${sha}`)
  output(process.env.GITHUB_OUTPUT, `sha=${sha}`)
}

try {
  if (command === 'pick') await pick()
  else if (command === 'merge' && args.length === 3) await merge(Number(args[0]), args[1], args[2])
  else throw new Error('usage: automerge.ts pick | merge <pr> <head sha> <base sha>')
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exit(1)
}
