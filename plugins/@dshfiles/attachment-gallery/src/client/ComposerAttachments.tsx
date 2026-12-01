import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ComposerAttachment, ComposerAttachmentsProps, ComposerImageAttachment } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { XIcon } from '@dshfiles/plugin-ui/icons'
import { AttachmentRail } from '../AttachmentRail.js'
import type { AttachmentRailItem } from '../AttachmentRail.js'
import { DropOverlay } from '../DropOverlay.js'
import { FileCard, type FileCardState } from '../FileCard.js'
import { ImageLightbox, type ImageLightboxLabels } from '@dshfiles/plugin-ui/components/image-lightbox'
import { AttachmentGalleryLabelsModel } from './labels.js'
import { installDocumentDropEvents } from './drop-events.js'
import { imageForReference } from './image-reference.js'
import styles from './ComposerAttachments.module.css'

const IMAGE_REFERENCE_OPEN_EVENT = 'dshfiles:open-image-reference'

interface ComposerRailItem extends AttachmentRailItem {
  attachment: ComposerAttachment
}

interface ComposerAttachmentsOwnerProps extends ComposerAttachmentsProps {
  galleryLabels: ImageLightboxLabels
}

/** Any status a fork of the conversation contract adds that is neither a receipt nor a refusal is still a live upload. */
const fileCardState = (upload: { readonly status: string } | undefined): FileCardState =>
  upload?.status === 'ready' ? 'ready' : upload?.status === 'error' ? 'error' : 'uploading'

export function ComposerAttachments({
  attachments,
  canAcceptDrop,
  onAddFiles,
  onRemoveAttachment,
  uploads,
  onRetryFile,
  dropLimits,
  galleryLabels,
  t,
}: ComposerAttachmentsOwnerProps) {
  const [preview, setPreview] = useState<ComposerImageAttachment | null>(null)
  const [dragActive, setDragActive] = useState(false)
  const dragDepth = useRef(0)
  const dropAnchor = useRef<HTMLSpanElement>(null)
  const closePreview = useCallback(() => {
    setPreview(null)
  }, [])
  useEffect(() => {
    if (preview !== null && !attachments.some(attachment => attachment.id === preview.id)) setPreview(null)
  }, [attachments, preview])

  useEffect(() => {
    const openReference = (event: Event): void => {
      if (!(event instanceof CustomEvent)) return
      const attachment = imageForReference(attachments, event.detail)
      if (attachment?.kind !== 'image') return
      event.preventDefault()
      setPreview(attachment)
    }
    window.addEventListener(IMAGE_REFERENCE_OPEN_EVENT, openReference)
    return () => window.removeEventListener(IMAGE_REFERENCE_OPEN_EVENT, openReference)
  }, [attachments])

  useEffect(() => installDocumentDropEvents(canAcceptDrop, onAddFiles, dragDepth, setDragActive, () => dropAnchor.current), [canAcceptDrop, onAddFiles])

  const railItems = useMemo<ComposerRailItem[]>(
    () =>
      attachments.map(attachment => ({
        id: attachment.id,
        attachment,
      })),
    [attachments],
  )
  const previewImages = useMemo(
    () =>
      attachments.flatMap(attachment =>
        attachment.kind === 'image' ? [{ id: attachment.id, src: attachment.previewUrl, alt: attachment.file.name || t('image.original') }] : [],
      ),
    [attachments, t],
  )
  const previewIndex = preview === null ? -1 : previewImages.findIndex(image => image.id === preview.id)

  return (
    <>
      {/* Marks where this composer is in the document, so a drop reaches the composer on screen and no other. */}
      <span ref={dropAnchor} data-attachment-drop-anchor="" style={{ display: 'none' }} />
      {dragActive && <DropOverlay disabled={!canAcceptDrop} labels={AttachmentGalleryLabelsModel.dropOverlayLabels(t, canAcceptDrop, dropLimits)} />}
      {railItems.length > 0 && (
        <div className={`${styles.rail} dshx-root`}>
          <AttachmentRail
            items={railItems}
            labels={AttachmentGalleryLabelsModel.attachmentRailLabels(t)}
            renderItem={item => {
              const attachment = item.attachment
              if (attachment.kind === 'file') {
                const upload = uploads[attachment.id]
                return (
                  <FileCard
                    name={attachment.file.name || t('file.label')}
                    bytes={attachment.file.size}
                    state={fileCardState(upload)}
                    {...(upload?.status === 'uploading' && upload.total !== undefined && upload.total > 0 ? { progress: upload.loaded / upload.total } : {})}
                    labels={AttachmentGalleryLabelsModel.fileCardLabels(t, attachment.file.name)}
                    onRemove={() => {
                      onRemoveAttachment(attachment.id)
                    }}
                    onRetry={() => {
                      onRetryFile(attachment.id)
                    }}
                  />
                )
              }
              return (
                <div className={styles.imageItem}>
                  <button
                    type="button"
                    className={styles.thumbnail}
                    title={t('image.openOriginal')}
                    aria-label={t('image.openOriginalLabel', { label: attachment.file.name || t('image.pending') })}
                    onClick={() => {
                      setPreview(attachment)
                    }}
                  >
                    <img src={attachment.previewUrl} alt={attachment.file.name || t('image.pending')} />
                  </button>
                  <button
                    type="button"
                    className={styles.remove}
                    aria-label={t('image.remove', { name: attachment.file.name })}
                    onClick={() => {
                      onRemoveAttachment(attachment.id)
                    }}
                  >
                    <XIcon size={12} />
                  </button>
                </div>
              )
            }}
          />
        </div>
      )}
      {preview !== null && previewIndex >= 0 && (
        <ImageLightbox images={previewImages} initialIndex={previewIndex} labels={galleryLabels} onClose={closePreview} />
      )}
    </>
  )
}
