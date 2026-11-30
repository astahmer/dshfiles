import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { PluginQueryProvider, errorMessage } from '@dshfiles/plugin-ui/query'
import { useEffect, useRef, useState } from 'react'
import { ProjectAddFlow, type ProjectAddView } from './project-add-flow.js'

/** A folder the Host refused to register: the flow reopens it in the folder step, where Add project retries. */
export interface ProjectAddFailure {
  readonly path: string
  readonly message: string
}

export interface ProjectAddFlowRenderProps extends DirectoryFlowOwnerProps {
  readonly initialView: ProjectAddView
  readonly failure: ProjectAddFailure | null
  readonly onClearFailure: () => void
}

interface FlowSession {
  readonly id: number
  readonly view: ProjectAddView
}

/**
 * Standalone owner for surfaces without a native directory-flow hole (the thread list's project picker, ⌘K):
 * ProjectAddFlow.open('browse' | 'create' | 'clone'). Mirrors the native owner's contract by registering the picked
 * folder on the Host (workspace.create resolves an already registered folder, so create/clone/init stay safe; adding an
 * existing folder needs it) and closing only once registration succeeds.
 */
export const ProjectAddFlowHost = (props: {
  readonly registerWorkspace: (absolutePath: string) => Promise<unknown>
  readonly renderFlow: (flow: ProjectAddFlowRenderProps) => JSX.Element
}): JSX.Element | null => {
  const [session, setSession] = useState<FlowSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<ProjectAddFailure | null>(null)
  const pendingRequest = useRef<number | null>(null)
  const requestCount = useRef(0)

  const reset = (): void => {
    pendingRequest.current = null
    setBusy(false)
    setFailure(null)
  }

  useEffect(
    () =>
      ProjectAddFlow.handle((view: ProjectAddView) => {
        reset()
        requestCount.current += 1
        setSession({ id: requestCount.current, view })
      }),
    [],
  )

  if (session === null) return null

  const close = (): void => {
    reset()
    setSession(null)
  }

  const adopt = (path: string): void => {
    if (pendingRequest.current !== null) return
    requestCount.current += 1
    const current = requestCount.current
    pendingRequest.current = current
    setBusy(true)
    setFailure(null)
    void props
      .registerWorkspace(path)
      .then(() => {
        if (pendingRequest.current !== current) return
        close()
      })
      .catch((cause: unknown) => {
        if (pendingRequest.current !== current) return
        pendingRequest.current = null
        setBusy(false)
        setFailure({ path, message: errorMessage(cause, 'Could not add this folder as a project.') })
      })
  }

  return (
    <PluginQueryProvider key={session.id}>
      {props.renderFlow({
        initialView: session.view,
        open: true,
        busy,
        failure,
        onClearFailure: () => setFailure(null),
        onPicked: adopt,
        onCancel: close,
        onError: () => undefined,
      })}
    </PluginQueryProvider>
  )
}
