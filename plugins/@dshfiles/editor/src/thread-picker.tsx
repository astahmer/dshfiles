import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@dshfiles/plugin-ui/components/ui/select'
import type { ThreadOption } from './recent-threads.js'

/** Which thread a page shows, and how to show another. */
export interface ThreadChoice {
  readonly threads: readonly ThreadOption[]
  readonly select: (threadId: string) => void
}

/** The thread a Files or Artifacts page shows, switchable in place (agent-toolkit's Capabilities page pattern). */
export const ThreadPicker = (props: ThreadChoice & { readonly value: string | undefined }): JSX.Element | null => {
  if (props.threads.length === 0) return null
  return (
    <Select {...(props.value === undefined ? {} : { value: props.value })} onValueChange={props.select}>
      <SelectTrigger aria-label="Thread" size="sm" className="dshx:w-64 dshx:max-w-full dshx:@max-pane-narrow:w-full">
        <SelectValue placeholder="Choose a thread" />
      </SelectTrigger>
      <SelectContent>
        {props.threads.map(thread => (
          <SelectItem key={thread.id} value={thread.id}>
            {thread.title}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}
