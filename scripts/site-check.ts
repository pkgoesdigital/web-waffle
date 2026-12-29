// Checks the live site and keeps one GitHub issue in step with the result.
// Used by .github/workflows/site-agent.yml; the checks live in
// src/lib/site-check.ts, covered by site-check.test.ts.
//   node scripts/site-check.ts [merged sha]
import { setTimeout as sleep } from 'node:timers/promises'
import { checkSite } from '../src/lib/site-check.ts'
import { github, repo } from './github-api.ts'

const ISSUE_TITLE = 'Site check failed'
const mergedSha = process.argv[2]

async function waitForDeploy(sha: string): Promise<string | null> {
  for (let attempt = 0; attempt < 40; attempt++) {
    const { statuses } = await github<{ statuses: { context: string; state: string }[] }>(
      `/repos/${repo}/commits/${sha}/status`
    )
    const state = statuses.find((status) => status.context === 'Vercel')?.state
    if (state === 'success') return null
    if (state === 'failure' || state === 'error') return `Vercel failed to deploy ${sha}`
    await sleep(15_000)
  }
  return `Vercel did not finish deploying ${sha} within 10 minutes`
}

const failures: string[] = []
if (mergedSha) {
  const problem = await waitForDeploy(mergedSha)
  if (problem) failures.push(problem)
}
failures.push(...(await checkSite(fetch)))

const issues = await github<{ number: number; title: string; body: string | null }[]>(
  `/repos/${repo}/issues?state=open&creator=github-actions%5Bbot%5D&per_page=100`
)
const open = issues.find((issue) => issue.title === ISSUE_TITLE)

if (failures.length === 0) {
  console.log('Site check passed.')
  if (open) {
    await github(`/repos/${repo}/issues/${open.number}`, {
      method: 'PATCH',
      body: { state: 'closed' },
    })
  }
} else {
  const body = [
    ...failures.map((failure) => `- ${failure}`),
    ...(mergedSha ? ['', `Checked right after auto-merging ${mergedSha}.`] : []),
  ].join('\n')
  console.error(body)
  if (!open) {
    await github(`/repos/${repo}/issues`, { method: 'POST', body: { title: ISSUE_TITLE, body } })
  } else if (open.body !== body) {
    await github(`/repos/${repo}/issues/${open.number}`, { method: 'PATCH', body: { body } })
  }
  process.exitCode = 1
}
