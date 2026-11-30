import type { DirectoryFlowOwnerProps } from '@deepseek-ai/dsh-client-ui-workspace/client'
import { PluginQueryProvider, errorMessage } from '@dshfiles/plugin-ui/query'
import { useEffect, useRef, useState } from 'react'
import { ProjectAddFlow, type ProjectAddView } from './project-add-flow.js'

export interface ProjectAddFlowRenderProps extends DirectoryFlowOwnerProps {
  readonly initialView: ProjectAddView
  readonly error: string | null
  readonly onClearError: () => void
}

interface FlowSession {
  readonly id: number
  readonly view: ProjectAddView
}

/**
 * Standalone owner for surfaces without a native directory-flow hole (the thread list's project picker, ⌘K):
 * ProjectAddFlow.open('browse' | 'create' | 'clone'). Mirrors the native owner's contract by registering the picked
 * folder on the Host (idempotent for create/clone/init, required when adding an existing folder) and closing only once
 * registration succeeds.
 */
export const ProjectAddFlowHost = (props: {
  readonly registerWorkspace: (absolutePath: string) => Promise<unknown>
  readonly renderFlow: (flow: ProjectAddFlowRenderProps) => JSX.Element
}): JSX.Element | null => {
  const [session, setSession] = useState<FlowSession | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const requestId = useRef(0)
  const sessionId = useRef(0)

  useEffect(
    () =>
      ProjectAddFlow.handle((view: ProjectAddView) => {
        requestId.current += 1
        sessionId.current += 1
        setBusy(false)
        setError(null)
        setSession({ id: sessionId.current, view })
      }),
    [],
  )

  if (session === null) return null

  const close = (): void => {
    requestId.current += 1
    setBusy(false)
    setError(null)
    setSession(null)
  }

  const adopt = (path: string): void => {
    if (busy) return
    const current = ++requestId.current
    setBusy(true)
    setError(null)
    void props
      .registerWorkspace(path)
      .then(() => {
        if (requestId.current !== current) return
        setBusy(false)
        setSession(null)
      })
      .catch((cause: unknown) => {
        if (requestId.current !== current) return
        setBusy(false)
        setError(errorMessage(cause, 'Could not add this folder as a project.'))
      })
  }

  return (
    <PluginQueryProvider key={session.id}>
      {props.renderFlow({
        initialView: session.view,
        open: true,
        busy,
        error,
        onClearError: () => setError(null),
        onPicked: adopt,
        onCancel: close,
        onError: setError,
      })}
    </PluginQueryProvider>
  )
}
