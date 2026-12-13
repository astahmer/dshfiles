import { SecretReferenceResolver } from '@dshfiles/credential-port'
import { describe, expect, it } from 'vitest'
import { automSearchSettings } from '../src/settings.js'

describe('Autom search settings', () => {
  it('defaults to the auto engine order and Autom locale defaults', () => {
    expect(automSearchSettings.schema({})).toEqual({ apiKey: '', engines: 'auto', country: '', language: '' })
  })

  it('starts unbound and does not activate a vault alias implicitly', async () => {
    const settings = automSearchSettings.schema({})
    await expect(SecretReferenceResolver.resolve({ referenceText: settings.apiKey, values: undefined, environmentValue: undefined })).resolves.toBeUndefined()
  })

  it('retains the explicit environment fallback with an empty setting', async () => {
    const settings = automSearchSettings.schema({})
    await expect(SecretReferenceResolver.resolve({ referenceText: settings.apiKey, values: undefined, environmentValue: 'synthetic-env-key' })).resolves.toBe(
      'synthetic-env-key',
    )
  })

  it('preserves and resolves a user-stored reference instead of selecting another alias', async () => {
    const settings = automSearchSettings.schema({ apiKey: 'secret:SYNTHETIC_AUTOM@dev' })
    await expect(
      SecretReferenceResolver.resolve({
        referenceText: settings.apiKey,
        values: {
          resolve: async input => {
            expect(input).toEqual({ reference: { alias: 'SYNTHETIC_AUTOM', environment: 'dev' }, cwd: null })
            return 'synthetic-vault-key'
          },
        },
        environmentValue: 'synthetic-env-key',
      }),
    ).resolves.toBe('synthetic-vault-key')
  })
})
