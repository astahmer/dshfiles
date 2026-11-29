import type {} from '@dshfiles/rich-composer/conversation-contract'
import type { ContextMenus, MenuActionView, MenuResolution } from '@deepseek-ai/dsh-client-ui-context-menu/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { Fragment, useEffect, useState, useSyncExternalStore } from 'react'
import {
  DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'

/** Render native header contributions inside the single thread menu, retaining their captured Session target. */
export function HeaderContextActions({ contextMenus, sessionId }: { readonly contextMenus: Pick<ContextMenus, 'resolve'>; readonly sessionId: SessionId }) {
  const [resolution, setResolution] = useState<MenuResolution | null>(null)
  useEffect(() => {
    const next = contextMenus.resolve({ kind: 'sessionHeader', value: { sessionId } })
    setResolution(next)
    return () => next.dispose()
  }, [contextMenus, sessionId])
  return resolution === null ? null : <ResolvedActions resolution={resolution} />
}

function ResolvedActions({ resolution }: { readonly resolution: MenuResolution }) {
  const actions = useSyncExternalStore(resolution.source.subscribe, resolution.source.getSnapshot, resolution.source.getSnapshot)
  if (actions.length === 0) return null
  return <><DropdownMenuSeparator /><ActionRows actions={actions} resolution={resolution} /></>
}

function ActionRows({ actions, resolution }: { readonly actions: readonly MenuActionView[]; readonly resolution: MenuResolution }) {
  return <>{actions.map(action => (
    <Fragment key={action.id}>
      {action.separatorBefore && <DropdownMenuSeparator />}
      {action.children === undefined
        ? <DropdownMenuItem disabled={action.disabled ?? false} variant={action.danger ? 'destructive' : 'default'} onSelect={() => resolution.select(action.id)}>{action.label}</DropdownMenuItem>
        : <DropdownMenuSub>
            <DropdownMenuSubTrigger disabled={action.disabled ?? false}>{action.label}</DropdownMenuSubTrigger>
            <DropdownMenuSubContent><ActionRows actions={action.children} resolution={resolution} /></DropdownMenuSubContent>
          </DropdownMenuSub>}
    </Fragment>
  ))}</>
}
