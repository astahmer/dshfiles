// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProjectAddFlow } from './project-add-flow.js'
import { ProjectAddFlowHost } from './project-add-flow-host.js'
import { ProjectFolderSetup } from './project-folder-setup.js'
import type { FolderInspection, ProjectLifecycleClient } from './project-lifecycle-api.js'

afterEach(cleanup)

const unusedMethod = async (): Promise<never> => {
  throw new Error('unexpected lifecycle call in test')
}

const lifecycleApiWithInspection = (inspection: FolderInspection): ProjectLifecycleClient => {
  const methods = {
    tools: unusedMethod,
    startClone: unusedMethod,
    cloneJobs: unusedMethod,
    cancelClone: unusedMethod,
    retryClone: unusedMethod,
    createProject: unusedMethod,
    inspect: async () => inspection,
    initProject: unusedMethod,
    readProjectConfig: unusedMethod,
    projects: unusedMethod,
    projectIdentities: unusedMethod,
    icon: unusedMethod,
    publishProject: unusedMethod,
    removeProject: unusedMethod,
  }
  return {
    ...methods,
    safe: {
      tools: unusedMethod,
      startClone: unusedMethod,
      cloneJobs: unusedMethod,
      cancelClone: unusedMethod,
      retryClone: unusedMethod,
      createProject: unusedMethod,
      inspect: async () => ({ ok: true, value: inspection }),
      initProject: unusedMethod,
      readProjectConfig: unusedMethod,
      projects: unusedMethod,
      projectIdentities: unusedMethod,
      icon: unusedMethod,
      publishProject: unusedMethod,
      removeProject: unusedMethod,
    },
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

describe('ProjectAddFlowHost', () => {
  it('registers an existing project folder on the Host before closing the dialog', async () => {
    let resolveRegister: (() => void) | undefined
    const registerWorkspace = vi.fn<(path: string) => Promise<void>>(
      () =>
        new Promise<void>(resolve => {
          resolveRegister = resolve
        }),
    )
    const api = lifecycleApiWithInspection(sonarInspection)

    render(
      <ProjectAddFlowHost
        registerWorkspace={registerWorkspace}
        renderFlow={flow => (
          <ProjectFolderSetup
            api={api}
            busy={flow.busy}
            error={flow.error}
            onAdded={path => flow.onPicked(path)}
            onClose={flow.onCancel}
            path={sonarInspection.path}
          />
        )}
      />,
    )

    act(() => {
      ProjectAddFlow.open('browse')
    })

    const addButton = await screen.findByRole('button', { name: 'Add project' })
    await waitFor(() => {
      expect(addButton.hasAttribute('disabled')).toBe(false)
    })

    fireEvent.click(addButton)
    expect(registerWorkspace).toHaveBeenCalledTimes(1)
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

  it('keeps the dialog open and shows the error when Host registration fails', async () => {
    const registerWorkspace = vi.fn<(path: string) => Promise<void>>().mockRejectedValueOnce(new Error('Workspace registration was refused.'))
    const api = lifecycleApiWithInspection(sonarInspection)

    render(
      <ProjectAddFlowHost
        registerWorkspace={registerWorkspace}
        renderFlow={flow => (
          <ProjectFolderSetup
            api={api}
            busy={flow.busy}
            error={flow.error}
            onAdded={path => flow.onPicked(path)}
            onClose={flow.onCancel}
            path={sonarInspection.path}
          />
        )}
      />,
    )

    act(() => {
      ProjectAddFlow.open('browse')
    })

    const addButton = await screen.findByRole('button', { name: 'Add project' })
    await waitFor(() => {
      expect(addButton.hasAttribute('disabled')).toBe(false)
    })

    fireEvent.click(addButton)

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Workspace registration was refused.')
    })
    expect(screen.getByRole('dialog')).not.toBeNull()
  })

  it('opens on the requested view and remounts cleanly when reopened', () => {
    const seen: string[] = []
    render(
      <ProjectAddFlowHost
        registerWorkspace={async () => undefined}
        renderFlow={flow => {
          seen.push(flow.initialView)
          return <div data-testid="flow-view">{flow.initialView}</div>
        }}
      />,
    )

    act(() => {
      ProjectAddFlow.open('create')
    })
    expect(screen.getByTestId('flow-view').textContent).toBe('create')

    act(() => {
      ProjectAddFlow.open('clone')
    })
    expect(screen.getByTestId('flow-view').textContent).toBe('clone')
    expect(seen).toEqual(['create', 'clone'])
  })
})
