// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectAddFlow } from './project-add-flow.js'
import { ProjectAddFlowHost, type ProjectAddFlowRenderProps } from './project-add-flow-host.js'
import { ProjectFolderSetup } from './project-folder-setup.js'
import type { FolderInspection, ProjectLifecycleClient } from './project-lifecycle-api.js'

afterEach(cleanup)

const unusedMethod = async (): Promise<never> => {
  throw new Error('unexpected lifecycle call in test')
}

const lifecycleApiWithInspection = (inspection: FolderInspection): ProjectLifecycleClient => {
  const unused = {
    tools: unusedMethod,
    startClone: unusedMethod,
    cloneJobs: unusedMethod,
    cancelClone: unusedMethod,
    retryClone: unusedMethod,
    createProject: unusedMethod,
    initProject: unusedMethod,
    readProjectConfig: unusedMethod,
    projects: unusedMethod,
    projectIdentities: unusedMethod,
    icon: unusedMethod,
    publishProject: unusedMethod,
    removeProject: unusedMethod,
  }
  return {
    ...unused,
    inspect: async () => inspection,
    safe: { ...unused, inspect: async () => ({ ok: true, value: inspection }) },
  }
}

const sonarInspection: FolderInspection = {
  kind: 'jujutsu',
  path: '/Users/me/dev/sonar',
  repositoryRoot: '/Users/me/dev/sonar',
  remoteUrl: 'https://github.com/example/sonar.git',
  defaultBranch: 'main',
  gitAbove: false,
  brokenJjMetadata: false,
  canEnableJujutsu: false,
  reason: null,
}

const folderStep = (flow: ProjectAddFlowRenderProps): JSX.Element => (
  <ProjectFolderSetup
    api={lifecycleApiWithInspection(sonarInspection)}
    busy={flow.busy}
    error={flow.failure?.message ?? null}
    onAdded={path => flow.onPicked(path)}
    onClose={flow.onCancel}
    path={sonarInspection.path}
  />
)

const enabledAddButton = async (): Promise<HTMLElement> => {
  const addButton = await screen.findByRole('button', { name: 'Add project' })
  await waitFor(() => {
    expect(addButton.hasAttribute('disabled')).toBe(false)
  })
  return addButton
}

describe('ProjectAddFlowHost', () => {
  it('registers an existing project folder on the Host before closing the dialog', async () => {
    let resolveRegister: (() => void) | undefined
    const registerWorkspace = vi.fn<(path: string) => Promise<void>>(
      () =>
        new Promise<void>(resolve => {
          resolveRegister = resolve
        }),
    )
    render(<ProjectAddFlowHost registerWorkspace={registerWorkspace} renderFlow={folderStep} />)
    act(() => {
      ProjectAddFlow.open('browse')
    })

    fireEvent.click(await enabledAddButton())
    expect(registerWorkspace).toHaveBeenCalledWith('/Users/me/dev/sonar')
    expect(screen.getByRole('dialog')).not.toBeNull()
    expect(screen.getByRole('button', { name: 'Add project' }).hasAttribute('disabled')).toBe(true)

    act(() => {
      resolveRegister?.()
    })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
  })

  it('keeps the dialog open, shows the error, and retries the registration', async () => {
    const registerWorkspace = vi
      .fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('Workspace registration was refused.'))
      .mockResolvedValueOnce(undefined)
    render(<ProjectAddFlowHost registerWorkspace={registerWorkspace} renderFlow={folderStep} />)
    act(() => {
      ProjectAddFlow.open('browse')
    })

    fireEvent.click(await enabledAddButton())
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Workspace registration was refused.')
    })
    expect(screen.getByRole('dialog')).not.toBeNull()

    fireEvent.click(await enabledAddButton())
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(registerWorkspace).toHaveBeenCalledTimes(2)
  })

  it('registers once when the folder is picked twice before the Host answers', () => {
    const registerWorkspace = vi.fn<(path: string) => Promise<void>>(() => new Promise<void>(() => undefined))
    render(
      <ProjectAddFlowHost
        registerWorkspace={registerWorkspace}
        renderFlow={flow => (
          <button
            onClick={() => {
              flow.onPicked('/Users/me/dev/sonar')
              flow.onPicked('/Users/me/dev/sonar')
            }}
            type="button"
          >
            Pick
          </button>
        )}
      />,
    )
    act(() => {
      ProjectAddFlow.open('browse')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Pick' }))
    expect(registerWorkspace).toHaveBeenCalledTimes(1)
  })

  it('hands a refused folder back with its path, whichever view picked it', async () => {
    const registerWorkspace = vi.fn<(path: string) => Promise<void>>().mockRejectedValueOnce(new Error('Workspace registration was refused.'))
    render(
      <ProjectAddFlowHost
        registerWorkspace={registerWorkspace}
        renderFlow={flow => (
          <div>
            <button onClick={() => flow.onPicked('/Users/me/dev/created')} type="button">
              Create
            </button>
            <output>{flow.failure === null ? 'none' : `${flow.failure.path}: ${flow.failure.message}`}</output>
          </div>
        )}
      />,
    )
    act(() => {
      ProjectAddFlow.open('create')
    })

    fireEvent.click(screen.getByRole('button', { name: 'Create' }))
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('/Users/me/dev/created: Workspace registration was refused.')
    })
  })

  it('opens on the requested view and remounts cleanly when reopened', () => {
    render(<ProjectAddFlowHost registerWorkspace={async () => undefined} renderFlow={flow => <div data-testid="flow-view">{flow.initialView}</div>} />)

    act(() => {
      ProjectAddFlow.open('create')
    })
    expect(screen.getByTestId('flow-view').textContent).toBe('create')

    act(() => {
      ProjectAddFlow.open('clone')
    })
    expect(screen.getByTestId('flow-view').textContent).toBe('clone')
  })
})
