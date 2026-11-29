import { CommandKeys, useRegistry } from '@dshfiles/dshx/client'
import { Button } from '@dshfiles/plugin-ui/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@dshfiles/plugin-ui/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@dshfiles/plugin-ui/components/ui/tooltip'
import { BotIcon, ClockIcon, EllipsisIcon, MousePointerClickIcon } from '@dshfiles/plugin-ui/icons'
import { Fragment, useRef, useState, useSyncExternalStore, type ComponentType } from 'react'
import { ComposerMoreItems, type ComposerBarPlacement, type ComposerMoreGroup, type ComposerMoreItem } from './composer-more.ts'

/** Group names rows used before the three groups (composer-more.ts), read as one of them. */
const LEGACY_GROUPS = new Map<string, ComposerMoreGroup>([
  ['add', 'compose'],
  ['side', 'compose'],
  ['mode', 'compose'],
  ['send', 'compose'],
  ['prompts', 'history'],
  ['destructive', 'turns'],
])

/** Draw order: compose, history, any group this menu does not know, turns last. */
const GROUP_RANK = new Map<string, number>([
  ['compose', 0],
  ['history', 1],
  ['turns', 3],
])
const UNKNOWN_RANK = 2

/** The verb throws work away; the legacy `destructive` group still says so. */
const isDestructive = (item: ComposerMoreItem): boolean => item.destructive === true || item.group === 'destructive'

const groupOf = (item: ComposerMoreItem): string => {
  const group = item.group ?? 'compose'
  return LEGACY_GROUPS.get(group) ?? group
}

/**
 * Glyphs for rows whose plugins do not pass one yet, by row id, so every row has an icon (one menu grammar: icons on
 * every item or none). A plugin's own `icon` wins.
 */
const KNOWN_ICONS = new Map<string, ComponentType<{ readonly className?: string | undefined }>>([
  ['@dshfiles/annotations.point', MousePointerClickIcon],
  ['@dshfiles/queue-reorder.send-later', ClockIcon],
  ['@dshfiles/agent-preset.choose', BotIcon],
])

/** The menu's groups in draw order, each sorted by `order`: compose, history, others, turns. */
export const groupRows = (items: readonly ComposerMoreItem[]): readonly (readonly ComposerMoreItem[])[] => {
  const byGroup = new Map<string, ComposerMoreItem[]>()
  for (const item of items) {
    const group = groupOf(item)
    byGroup.set(group, [...(byGroup.get(group) ?? []), item])
  }
  const rank = (group: string): number => GROUP_RANK.get(group) ?? UNKNOWN_RANK
  return [...byGroup.entries()]
    .sort(([left], [right]) => rank(left) - rank(right))
    .map(([, rows]) => rows.sort((left, right) => (left.order ?? 100) - (right.order ?? 100)))
}

/** Only real keys are hinted, in the one KeyHint form; a slash command (`/prompts`) is not a key. */
const hintKeys = (keys: readonly string[] | undefined): readonly string[] => (keys ?? []).filter(spec => CommandKeys.parse(spec) !== undefined)

/**
 * The composer bar's one More (⋯) button (polish pass b:r4et): undo, rewind, redo and saved prompts as labelled rows
 * with their keys, instead of four icons always in the bar. On a phone the kit menu presents as a bottom sheet. Hidden
 * while the user pins those controls back into the bar, and while no plugin adds a row.
 */
export const ComposerMoreMenu = (props: { readonly sessionId: string; readonly placement: ComposerBarPlacement }): JSX.Element | null => {
  const items = useRegistry(ComposerMoreItems)
  const pinned = useSyncExternalStore(props.placement.subscribe, props.placement.pinned, props.placement.pinned)
  const [open, setOpen] = useState(false)
  // The row picked in this menu, run once the menu has unmounted (see onCloseAutoFocus).
  const picked = useRef<ComposerMoreItem | null>(null)
  if (pinned || items.length === 0) return null
  const label = 'More composer actions'
  return (
    <TooltipProvider delayDuration={500}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                aria-label={label}
                className="dshx-root dshx:text-muted-foreground dshx:hover:text-foreground dshx:data-[state=open]:bg-accent dshx:data-[state=open]:text-foreground"
                data-composer-more=""
                // Keep the editor's caret and selection while the menu opens.
                onMouseDown={event => event.preventDefault()}
                size="icon-sm"
                type="button"
                variant="ghost"
              >
                <EllipsisIcon />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          {open ? null : <TooltipContent side="top">More: undo, history, saved prompts</TooltipContent>}
        </Tooltip>
        <DropdownMenuContent
          align="end"
          side="top"
          className="dshx-root dshx:min-w-60"
          aria-label={label}
          // A row opens another plugin's popover or dialog: handing focus back to ⋯ would dismiss it at once. Radix fires
          // this when the content unmounts, after its exit animation. Only then does the picked row run: while the menu
          // still animates out its focus trap pulls focus back from a freshly opened popover, which then closes itself
          // as "focus outside" (b:2cep: Saved prompts and Prompt history vanished right after opening).
          onCloseAutoFocus={event => {
            event.preventDefault()
            const item = picked.current
            picked.current = null
            if (item !== null) window.setTimeout(() => item.select(props.sessionId), 0)
          }}
        >
          {groupRows(items.filter(item => item.visible?.(props.sessionId) !== false)).map((group, index) => (
            <Fragment key={group[0]?.id ?? String(index)}>
              {index === 0 ? null : <DropdownMenuSeparator />}
              {group.map(item => {
                const Icon = item.icon ?? KNOWN_ICONS.get(item.id)
                const keys = hintKeys(item.keys)
                const disabled = item.available?.(props.sessionId) === false
                return (
                  <DropdownMenuItem
                    data-composer-more-item={item.id}
                    disabled={disabled}
                    key={item.id}
                    // A disabled row keeps the disabled look: a red row that cannot be picked reads as an error.
                    variant={isDestructive(item) && !disabled ? 'destructive' : 'default'}
                    {...(keys.length === 0 ? {} : { keys })}
                    // Runs after the menu has unmounted, so the plugin's own popover or dialog opens on a settled page.
                    onSelect={() => {
                      picked.current = item
                    }}
                  >
                    {Icon === undefined ? (
                      <span aria-hidden className="dshx:size-4 dshx:shrink-0" data-composer-more-icon="none" />
                    ) : (
                      <Icon className="dshx:size-4" />
                    )}
                    {item.label}
                  </DropdownMenuItem>
                )
              })}
            </Fragment>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </TooltipProvider>
  )
}
