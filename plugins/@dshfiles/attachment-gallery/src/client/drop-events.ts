/** Document drag-and-drop listeners owned by one mounted attachment view. */
import type { ComposerAttachmentsProps } from '@deepseek-ai/dsh-client-ui-conversation/client'

/**
 * Members of a drop that are directories. The `File` a directory drop yields
 * is indistinguishable from an empty file, so the entry API is the only
 * source of that fact; browsers without it report no directories.
 */
function droppedDirectories(dataTransfer: DataTransfer, files: readonly File[]): ReadonlySet<File> {
  const directories = new Set<File>()
  let fileIndex = 0
  for (const item of dataTransfer.items) {
    if (item.kind !== 'file') continue
    const file = files[fileIndex++]
    if (item.webkitGetAsEntry === undefined) continue
    if (item.webkitGetAsEntry()?.isDirectory !== true) continue
    if (file !== undefined) directories.add(file)
  }
  return directories
}

/** One mounted attachment view: its composer's place in the document, read when a drag or drop arrives. */
interface DropView {
  readonly anchor: () => Element | null
}

/** Every mounted view, in mount order. A drop addresses at most one of them. */
const views = new Set<DropView>()

/**
 * A view whose composer is on screen. A thread Workbench keeps mounted after its panel closed waits in a container
 * outside the document, and a hidden or inert subtree is not a place to drop a file: neither takes a drop.
 */
const addressable = (view: DropView): boolean => {
  const anchor = view.anchor()
  return anchor !== null && anchor.isConnected && anchor.closest('[inert], [hidden]') === null
}

/** How many ancestors, itself included, an element shares with the chain of the drop target. */
const sharedDepth = (anchor: Element, targetChain: ReadonlySet<Node>): number => {
  let depth = 0
  for (let node: Node | null = anchor; node !== null; node = node.parentNode) if (targetChain.has(node)) depth += 1
  return depth
}

/**
 * The one view a drop belongs to: among the composers on screen, the one nearest the drop point in the document (the
 * thread the file was dropped on, with two threads side by side), the earliest mounted on a tie.
 */
const dropTarget = (event: Event): DropView | undefined => {
  const candidates = [...views].filter(addressable)
  if (candidates.length < 2) return candidates[0]
  const chain = new Set<Node>()
  for (let node = event.target instanceof Node ? event.target : null; node !== null; node = node.parentNode) chain.add(node)
  let best: DropView | undefined
  let bestDepth = -1
  for (const view of candidates) {
    const anchor = view.anchor()
    const depth = anchor === null ? -1 : sharedDepth(anchor, chain)
    if (depth > bestDepth) {
      best = view
      bestDepth = depth
    }
  }
  return best
}

/**
 * Install one attachment view's file-drop listeners.
 *
 * Every mounted composer installs these on the document, and several are mounted at once: the thread on screen, a
 * second one in the side panel, and the threads Workbench keeps mounted off screen. Each used to add a dropped file to
 * its own draft, so one drop attached the file to every one of those threads. Only the view the drop addresses adds it.
 * @param canAcceptDrop - whether this view accepts the dropped files.
 * @param onAddFiles - attachment intake callback.
 * @param dragDepth - the view's retained nested-drag counter.
 * @param setDragActive - publish whether a file drag is active.
 * @param anchor - an element rendered where this view's composer is, or null while it has none.
 * @returns cleanup for exactly these listeners.
 */
export function installDocumentDropEvents(
  canAcceptDrop: ComposerAttachmentsProps['canAcceptDrop'],
  onAddFiles: ComposerAttachmentsProps['onAddFiles'],
  dragDepth: { current: number },
  setDragActive: (active: boolean) => void,
  anchor: () => Element | null,
): () => void {
  const view: DropView = { anchor }
  views.add(view)
  const fileTransfer = (event: globalThis.DragEvent): DataTransfer | null => {
    const dataTransfer = event.dataTransfer
    if (dataTransfer === null || !dataTransfer.types.includes('Files')) return null
    return dataTransfer
  }
  const reset = (): void => {
    dragDepth.current = 0
    setDragActive(false)
  }
  const onDragEnter = (event: globalThis.DragEvent): void => {
    if (fileTransfer(event) === null) return
    event.preventDefault()
    // An off-screen view shows no overlay and keeps no drag state it would never be told to clear.
    if (!addressable(view)) return
    dragDepth.current += 1
    setDragActive(true)
  }
  const onDragOver = (event: globalThis.DragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    dataTransfer.dropEffect = canAcceptDrop ? 'copy' : 'none'
  }
  const onDragLeave = (event: globalThis.DragEvent): void => {
    if (fileTransfer(event) === null) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragActive(false)
    const leftViewport = event.clientX <= 0 || event.clientY <= 0 || event.clientX >= window.innerWidth || event.clientY >= window.innerHeight
    if ((event.target === document.documentElement || event.target === document.body) && leftViewport) reset()
  }
  const onDrop = (event: globalThis.DragEvent): void => {
    const dataTransfer = fileTransfer(event)
    if (dataTransfer === null) return
    event.preventDefault()
    reset()
    if (dropTarget(event) !== view) return
    if (canAcceptDrop) {
      const files = [...dataTransfer.files]
      onAddFiles(files, droppedDirectories(dataTransfer, files))
    }
  }
  document.addEventListener('dragenter', onDragEnter)
  document.addEventListener('dragover', onDragOver)
  document.addEventListener('dragleave', onDragLeave)
  document.addEventListener('drop', onDrop)
  window.addEventListener('dragend', reset)
  return () => {
    views.delete(view)
    document.removeEventListener('dragenter', onDragEnter)
    document.removeEventListener('dragover', onDragOver)
    document.removeEventListener('dragleave', onDragLeave)
    document.removeEventListener('drop', onDrop)
    window.removeEventListener('dragend', reset)
  }
}
