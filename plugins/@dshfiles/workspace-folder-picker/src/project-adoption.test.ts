import { describe, expect, it } from 'vitest'
import { ProjectAdoption } from './project-adoption.js'

describe('ProjectAdoption.register', () => {
  it('registers the chosen folder on the Host', async () => {
    const registered: string[] = []
    await ProjectAdoption.register(async path => {
      registered.push(path)
    }, '/Users/me/Dev/skymo')
    expect(registered).toEqual(['/Users/me/Dev/skymo'])
  })

  it('turns a refusal into a message that names the folder and the next step', async () => {
    const refused = ProjectAdoption.register(() => Promise.reject(new Error('Workspace registration was refused.')), '/Users/me/Dev/skymo')
    await expect(refused).rejects.toThrow(
      'DSH did not add /Users/me/Dev/skymo to the project list (Workspace registration was refused). Check that the folder still exists and is readable, then choose Add project again.',
    )
  })

  it('keeps the message readable when the cause has no text', () => {
    expect(ProjectAdoption.failureMessage('/tmp/x', 'boom')).toBe(
      'DSH did not add /tmp/x to the project list. Check that the folder still exists and is readable, then choose Add project again.',
    )
  })
})
