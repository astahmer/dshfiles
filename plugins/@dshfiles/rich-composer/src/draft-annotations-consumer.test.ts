import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

it('compiles shipped draft annotations without requiring consumers to allow TypeScript import extensions', () => {
  const require = createRequire(import.meta.url)
  const compiler = join(dirname(require.resolve('typescript/package.json')), 'bin', 'tsc')
  const entry = fileURLToPath(new URL('./native/input/draft-annotations.ts', import.meta.url))
  // Compile the real module and its imports, not a copied import string. A consumer need not opt into .ts value imports.
  const diagnostics = execFileSync(
    process.execPath,
    [
      compiler,
      '--ignoreConfig',
      '--noEmit',
      '--allowImportingTsExtensions',
      'false',
      '--skipLibCheck',
      '--module',
      'NodeNext',
      '--moduleResolution',
      'NodeNext',
      '--target',
      'ES2023',
      '--jsx',
      'react-jsx',
      entry,
    ],
    { encoding: 'utf8', timeout: 20_000 },
  )
  expect(diagnostics).toBe('')
}, 25_000)
