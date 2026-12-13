import { readFileSync } from 'node:fs'

const [, , reportPath, revision] = process.argv
if (!reportPath || !/^[a-f0-9]{40}$/u.test(revision ?? ''))
  throw new Error('Usage: node evals/offline-receipt.mjs <vitest-json-report> <40-hex-fixture-revision>')
const report = JSON.parse(readFileSync(reportPath, 'utf8'))
const catalog = JSON.parse(readFileSync(new URL('./catalog.json', import.meta.url), 'utf8'))
const known = new Set(catalog.schemas.map(tool => tool.name))
const persistedName = name => (known.has(name) ? name : 'unknown')
const cases = report.testResults
  .flatMap(file => file.assertionResults)
  .flatMap(row => {
    const result = row.meta?.harness?.run?.artifacts?.sanitizedFixtureResult
    if (result === undefined) return []
    if (row.status !== 'passed' || result.attempts.some(attempt => attempt.providerTokenUsage !== null || attempt.providerCostUsd !== null)) {
      throw new Error('Offline receipt requires a successful scripted-only report')
    }
    return [
      {
        id: result.id,
        arm: result.arm,
        startedAt: result.startedAt,
        endedAt: result.endedAt,
        success: result.success,
        sequence: result.sequence,
        neededToolCoverage: result.neededToolCoverage,
        abstention: result.abstention,
        unauthorizedCalls: result.unauthorizedCalls,
        unauthorizedMutatingCalls: result.unauthorizedMutatingCalls,
        modelToolCalls: result.modelToolCalls,
        searchResponseBytes: result.searchResponseBytes,
        searchRankings: result.searchRankings.map(ranking => ranking.map(persistedName)),
        searchMetrics: result.searchMetrics,
        calls: result.calls.map(call => ({ name: persistedName(call.name), argumentBytes: call.argumentBytes, satisfied: call.satisfied })),
        resultBytes: result.executed.reduce((bytes, call) => bytes + call.resultBytes, 0),
        attempts: result.attempts.map(attempt => ({
          schemaBytes: attempt.schemaBytes,
          requestJsonBytes: attempt.requestJsonBytes,
          contextTokenEstimate: attempt.contextTokenEstimate,
          elapsedMs: attempt.elapsedMs,
        })),
      },
    ]
  })
if (report.success !== true || cases.length !== 24) throw new Error('Expected 12 successful scripted cases in both arms and passing safety checks')
console.log(
  JSON.stringify(
    {
      schemaVersion: 1,
      kind: 'offline-scripted-preflight',
      revision,
      sourceTools: catalog.sourceTools,
      sampleTools: catalog.schemas.length,
      catalogSha256: catalog.catalogSha256,
      catalogSeed: catalog.seed,
      modelSeed: null,
      requestedModelInMockHttpCapture: 'gpt-6.2-sol',
      requestedEffortInMockHttpCapture: 'high',
      actualModel: null,
      actualProvider: null,
      providerUsage: null,
      providerCostUsd: null,
      realModelRequests: 0,
      totalAssertions: report.numTotalTests,
      cases,
    },
    null,
    2,
  ),
)
