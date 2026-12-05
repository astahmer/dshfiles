import { memo, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { JsonBlock, MarkdownDelegateProvider, useMarkdownDelegate } from '@deepseek-ai/dsh-client-ui-primitives'
import { resolveWorkspacePath } from '@deepseek-ai/dsh-util-workspace-path'
import { readImageOrigin } from './image-gallery.ts'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ConversationLocationDataStore, ConversationTurnDataMap } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatNodeHookContext, ChatNodeOwnerProps, ChatFlowSlotProps, UsePresentation } from '../contract/slots.ts'
import { hasAssistantReplyContent } from '../contract/assistant-content.ts'
import type { ChatNode } from '../contract/chat-nodes.ts'
import type { ChatNodeStore } from '../contract/snapshot.ts'
import { isAtOrOutside } from '../contract/group-tree.ts'
import { turnProcessAlwaysOpen } from '../contract/turn-process.ts'
import { turnProcessOpen } from '../stores.ts'
import { isRoutineContextNode, showsRoutineContext } from './context-rows.ts'
import { hiddenOrCollapsing } from './flow-motion.ts'
import { revealRun, RunFoldSummary, useRunFoldHidden, type RunFoldMembership, type RunFoldPlacement } from './RunFold.tsx'
import { SinceYouLeftContext } from './SinceYouLeftCard.tsx'
import css from './ChatView.module.css'

interface ChatNodeSeatProps extends ChatNodeOwnerProps {
  readonly nodeKey: string
  /** A replaced Builder must rebind keyed hooks even when references and keys survive. */
  readonly nodeStore: ChatNodeStore
  readonly useChatNode: ChatFlowSlotProps['useChatNode']
  readonly useChatNodeProcess: ChatFlowSlotProps['useChatNodeProcess']
  readonly usePresentation: UsePresentation
  readonly useStore: ChatFlowSlotProps['useStore']
  readonly actions: ChatFlowSlotProps['actions']
  readonly renderSlot: ChatFlowSlotProps['renderSlot']
  readonly t: ChatFlowSlotProps['t']
  readonly useChatNodeBottom: ChatFlowSlotProps['useChatNodeBottom']
  readonly deferCollapse: boolean
  readonly useGroupAction: ChatFlowSlotProps['useGroupAction']
  /** dshfiles (b:7rv2): this row's place in a folded run of background jobs or subagents. */
  readonly runFold?: RunFoldPlacement | undefined
  /** dshfiles (round 21 D6): a failed call kept outside a process group that the group's run counts, and that run. */
  readonly runFoldAbsorbed?: RunFoldMembership | undefined
}

type RoutedChatNodeOwner = {
  [Kind in ChatNode['kind']]: ChatNodeOwnerProps & { readonly node: ChatNode<Kind> }
}[ChatNode['kind']]

function turnDataOf(node: ChatNode | undefined): ConversationLocationDataStore<ConversationTurnDataMap> | undefined {
  const location = node?.location
  return location?.kind === 'turn' || location?.kind === 'step' ? location.turn.data : undefined
}

function turnOf(node: ChatNode | undefined): number | undefined {
  const location = node?.location
  return location?.kind === 'turn' || location?.kind === 'step' ? location.turn.turn : undefined
}

/** The row's Step, so a focus request (`@dshfiles/chat/chat-focus`) can find it; tool rows carry their call id natively. */
function stepOf(node: ChatNode | undefined): number | undefined {
  return node?.location.kind === 'step' ? node.location.step.step : undefined
}

/**
 * Subscribe, apply Turn-process visibility, and dispatch one stable Context key.
 * Policy reads select this seat's own conclusion, so a mode change re-renders
 * only seats whose visibility actually changes.
 */
export const ChatNodeSeat = memo(function ChatNodeSeat({
  nodeKey, groupPart, useChatNode, useChatNodeProcess, usePresentation,
  cwd, openFile, inspectCall, forkAt,
  loadImage, useProjection, useStore, actions, renderSlot, t, useChatNodeBottom, deferCollapse, useGroupAction,
  nodeStore, runFold, runFoldAbsorbed,
}: ChatNodeSeatProps) {
  const bottom = useChatNodeBottom(nodeKey)
  const node = useChatNode(nodeKey)
  const routedNode = node as ChatNode | undefined
  const turn = turnOf(routedNode)
  const markdown = useMarkdownDelegate()
  const scopedFileOpen: ChatNodeOwnerProps['openFile'] = useCallback((path, options) => {
    const imageOrigin = routedNode?.kind === 'tool-call'
      ? { kind: 'tool' as const, turn, resultSeq: readImageOrigin(routedNode.data.root, path, value => resolveWorkspacePath(cwd, value)) }
      : { kind: 'link' as const, turn }
    openFile(path, { ...options, imageOrigin })
  }, [routedNode, turn, openFile, cwd])
  const openMarkdown: typeof markdown.openFile = useCallback((path, options) => {
    openFile(path, { ...options, imageOrigin: { kind: 'link', turn } })
  }, [openFile, turn])
  const processPresentation = useChatNodeProcess(nodeKey)
  const processSpec = processPresentation?.spec
  const storedOpen = useStore(state => processSpec !== undefined
    && turnProcessOpen(state, processSpec, bottom === true && deferCollapse))
  const liveProcess = processPresentation !== undefined && !processPresentation.turnClosed
  const interleavedInput = processPresentation?.hasInterleavedInput === true
  const alwaysOpen = liveProcess || interleavedInput || turnProcessAlwaysOpen(routedNode)
  const processOpen = alwaysOpen || storedOpen
  const setOpen = useCallback((open: boolean) => {
    if (processSpec !== undefined && !alwaysOpen) {
      actions.setTurnProcessOpen(processSpec.turn, processSpec.answerStep ?? 0, open)
    }
  }, [actions, processSpec, alwaysOpen])
  const foldCompleted = usePresentation(policy => policy.foldCompletedTurns)
  const keepReplies = usePresentation(policy => policy.foldedReplies === 'all')
  // dshfiles (unslop T1): the context the Host injects on its own is a row only in the Verbose view mode.
  const routineContextShown = usePresentation(policy => showsRoutineContext(policy.mode))
  // A loaded end makes a partial historical Turn eligible without its start.
  const processWindowReady = processSpec !== undefined
    && processPresentation !== undefined
    && foldCompleted
    && processPresentation.turn === processSpec.turn
    && (processPresentation.turnStarted || processPresentation.turnClosed)
  // With every reply kept, an Assistant reply stays outside whole-Turn folding; its reasoning remains process content.
  const replyRow = keepReplies
    && routedNode?.kind === 'assistant-step'
    && groupPart !== 'reasoning'
    && hasAssistantReplyContent(routedNode.data.blocks)
  const processMember = routedNode !== undefined
    && processWindowReady
    && !replyRow
    && !isAtOrOutside(routedNode, 'turn')
    && routedNode.anchorSeq >= processSpec.processStartSeq
    && (liveProcess || processSpec.answerAnchorSeq === null || routedNode.anchorSeq < processSpec.answerAnchorSeq
      || (groupPart === 'reasoning' && routedNode.kind === 'assistant-step' && routedNode.data.step === processSpec.answerStep))
  const processAnswer = routedNode !== undefined
    && processWindowReady
    && !liveProcess
    && groupPart !== 'reasoning'
    && routedNode.kind === 'assistant-step'
    && routedNode.data.step === processSpec.answerStep
  // Independent of folding, so every work-details mode can open an unread thread at its answer.
  const finalAnswer = routedNode?.kind === 'assistant-step'
    && groupPart !== 'reasoning'
    && processPresentation?.turnClosed === true
    && processSpec !== undefined
    && routedNode.data.step === processSpec.answerStep
  // dshfiles: an unread thread opens at this answer, so "Since you left" (divider and recap) rides at its top.
  const sinceYouLeft = useContext(SinceYouLeftContext)
  const sinceHere = finalAnswer && sinceYouLeft?.answerTurn !== undefined && sinceYouLeft.answerTurn === turn ? sinceYouLeft.element : null
  const ownsDisclosure = routedNode?.kind === 'turn-process' || processAnswer || replyRow
  const foldable = processWindowReady
    && (liveProcess || processMember || ownsDisclosure)
  const turnProcess = useMemo(() => processSpec === undefined
    ? undefined
    : {
      spec: processSpec,
      foldable,
      hasContent: !interleavedInput && (processSpec.inlineReasoning || (keepReplies
        // A Turn whose only process rows are hidden Context has nothing to disclose.
        ? processPresentation?.hasNonReplyProcess === true && (routineContextShown || !processPresentation.onlyRoutineContext)
        : processPresentation?.hasExternalProcess === true)),
      open: processOpen,
      setOpen,
    }, [
    foldable, interleavedInput, keepReplies, processOpen, processSpec, routineContextShown,
    processPresentation?.hasExternalProcess, processPresentation?.hasNonReplyProcess, processPresentation?.onlyRoutineContext, setOpen,
  ])
  const controllerInactive = routedNode?.kind === 'turn-process'
    && foldCompleted && !foldable
  const processHidden = controllerInactive || (foldable && processMember && !processOpen)
  // dshfiles (b:7rv2): a collapsed run hides its members; the head keeps the summary and hides only its own card.
  const runHidden = useRunFoldHidden(runFold, nodeKey)
  const runHead = runFold?.head
  const memberRunHidden = runHidden && runHead === undefined
  const revealProcess = useCallback(() => {
    if (memberRunHidden) revealRun(runFold)
    if (processMember) setOpen(true)
  }, [memberRunHidden, runFold, processMember, setOpen])
  const wrapperRef = useGroupAction(processHidden || memberRunHidden, revealProcess)
  const [disclosureReset] = useState(() => createSnapshotStore(0))
  const turnData = turnDataOf(routedNode)
  const hookContext = useMemo<ChatNodeHookContext>(
    () => ({ turnData, disclosureReset, useGroupAction }), [turnData, disclosureReset, useGroupAction],
  )
  useEffect(() => {
    if (processMember && processHidden && wrapperRef.current !== null && hiddenOrCollapsing(wrapperRef.current)) {
      disclosureReset.set(disclosureReset.getSnapshot() + 1)
    }
  }, [processMember, processHidden, wrapperRef, disclosureReset])
  const owner = useMemo<ChatNodeOwnerProps | null>(() => node === undefined
    ? null
    : {
      ...groupPart === undefined ? {} : { groupPart },
      cwd,
      openFile: scopedFileOpen,
      inspectCall,
      forkAt,
      loadImage,
      useProjection,
      turnProcess,
    }, [
    node, groupPart, cwd, scopedFileOpen, inspectCall, forkAt,
    loadImage, useProjection, turnProcess,
  ])
  if (routedNode === undefined || owner === null) return null
  // The seat stays mounted and empty: an empty seat takes no space (ChatView.module.css), and unmounting it would
  // detach the element the fold's visibility hooks hold.
  const routineContextHidden = !routineContextShown && isRoutineContextNode(routedNode)
  // Runtime dispatch owns the correlation: every Node's discriminant is the
  // keyed-slot entry passed alongside that same Node. TypeScript does not
  // distribute an object containing a union into a union of objects itself.
  const routedOwner = { ...owner, node: routedNode } as RoutedChatNodeOwner
  const flowKey = groupPart === undefined || groupPart === 'response' ? routedNode.key : JSON.stringify([routedNode.key, groupPart])
  const rendered = routineContextHidden ? null : renderSlot('conversation.chat.node', routedOwner, {
    entryKey: routedNode.kind,
    hookContext,
    fallback: (
      <JsonBlock
        label={t('message.unknownSurface', { type: routedNode.kind })}
        payload={routedNode.data}
        truncatedLabel={total => t('json.truncated', { total })}
      />
    ),
  })
  const content = rendered === null ? null : <MarkdownDelegateProvider {...markdown} openFile={openMarkdown}>{rendered}</MarkdownDelegateProvider>
  return (
    <div
      ref={wrapperRef}
      className={css.flowItem}
      data-chat-anchor-key={flowKey}
      data-chat-flow-key={flowKey}
      data-chat-paging-anchor={routedNode.kind !== 'turn-process' || undefined}
      data-chat-node-key={routedNode.key}
      data-chat-group-part={groupPart}
      data-chat-flow-kind={routedNode.kind}
      data-chat-turn={turn}
      data-chat-step={stepOf(routedNode)}
      data-turn-process-member={processMember || undefined}
      data-turn-process-hidden={processHidden || undefined}
      // A row a run took in from after its group is a member too: its row reads as one of the run's (round 22, item 9).
      data-run-fold-member={runFold === undefined ? (runFoldAbsorbed === undefined ? undefined : 'absorbed') : runHead === undefined ? 'member' : 'head'}
      // Council round 23, item 1: the run and its size, so the rows of a run of three or more share a title column.
      data-run-fold-run={(runFold ?? runFoldAbsorbed)?.runKey}
      data-run-fold-size={(runFold ?? runFoldAbsorbed)?.size}
      data-chat-final-answer={finalAnswer || undefined}
      data-routine-context-hidden={routineContextHidden || undefined}
    >
      {sinceHere}
      {runFold === undefined || runHead === undefined ? content : (
        <>
          <RunFoldSummary runKey={runFold.runKey} memberKeys={runHead.memberKeys} nodeStore={nodeStore} t={t} />
          <div hidden={runHidden || undefined} data-run-fold-card="">{content}</div>
        </>
      )}
    </div>
  )
})
