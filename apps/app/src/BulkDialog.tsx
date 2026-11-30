import { useEffect, useRef, useState } from 'react'
import { Button, Input } from '@stepdoc/ui'
import type { GuideSummary } from '@stepdoc/storage'
import { getStorage, changed } from './repository'
import { useActivity } from './activity'
import { navigate } from './navigation'
import { libraryUrl } from './model'
import { collectionName } from './editor/recovery'
import { updateGuideSet, type BulkAction, type BulkResult } from './bulk'

export function BulkDialog({
  open,
  ids,
  guides,
  search,
}: {
  open: boolean
  ids: readonly string[]
  guides: readonly GuideSummary[]
  search: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const params = new URLSearchParams(search)
  const requested = params.get('bulk-action')
  const kind: BulkAction['kind'] | 'backup' | 'site' =
    requested === 'archive' ||
    requested === 'restore' ||
    requested === 'backup' ||
    requested === 'site'
      ? requested
      : 'collection'
  const collection = (params.get('bulk-collection') ?? '').slice(0, 80)
  const siteTitle = (params.get('bulk-title') ?? '').slice(0, 200)
  const siteBase = (params.get('bulk-base') ?? '').slice(0, 2000)
  const [prepared, setPrepared] = useState(0)
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<BulkResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const announce = useActivity()
  useEffect(() => {
    if (open) {
      setProgress(null)
      setError(null)
      dialog.current?.showModal()
    } else dialog.current?.close()
    return () => job.current?.abort()
  }, [open])
  const close = (done = false) =>
    navigate(
      libraryUrl(search, {
        bulk: null,
        'bulk-action': null,
        'bulk-collection': null,
        'bulk-title': null,
        'bulk-base': null,
        ...(done ? { selected: null, select: null } : {}),
      }),
      true,
    )
  const cancel = () => {
    job.current?.abort()
    if (busy)
      announce(
        kind === 'backup' || kind === 'site'
          ? 'Selected export cancelled. Source guides were kept.'
          : 'Bulk update stopped. Completed changes were kept; retry reads current guides.',
      )
  }
  const apply = async () => {
    if (job.current || !ids.length) return
    const controller = new AbortController()
    job.current = controller
    setBusy(true)
    setError(null)
    setPrepared(0)
    try {
      const adapter = await getStorage()
      if (kind === 'site') {
        const { prepareSite, download } = await import('./exports/client')
        const file = await prepareSite(
          adapter,
          await adapter.getGuide(ids[0]!),
          {
            title: siteTitle.trim() || 'Selected guides',
            baseUrl: siteBase.trim() || undefined,
            scope: 'library',
            selection: ids,
          },
          controller.signal,
        )
        controller.signal.throwIfAborted()
        download(file)
        announce(
          'Selected documentation site downloaded. Archived guides were excluded. Source guides were kept; nothing was deployed.',
        )
        close()
        return
      }
      if (kind === 'backup') {
        const { prepareWorkspace, download } = await import('./exports/client')
        const file = await prepareWorkspace(
          adapter,
          controller.signal,
          setPrepared,
          ids,
        )
        controller.signal.throwIfAborted()
        download(file)
        announce(
          `Backup of ${ids.length} selected guides downloaded. Source guides were kept; import restores private copies.`,
        )
        close()
        return
      }
      const action: BulkAction =
        kind === 'collection'
          ? { kind, target: collectionName(collection) }
          : { kind }
      const result = await updateGuideSet(adapter, ids, action, {
        signal: controller.signal,
        progress: setProgress,
      })
      if (result.updated) changed()
      if (controller.signal.aborted) return
      if (result.pending) {
        const message = `${result.updated} updated, ${result.skipped} already matching or unavailable, ${result.pending} pending. Completed changes were kept. Retry reads current guides.`
        setError(message)
        announce(message)
      } else {
        announce(
          `${result.updated} guides updated; ${result.skipped} already matching or unavailable. Content and history were kept.`,
        )
        close(true)
      }
    } catch (failure) {
      if (!controller.signal.aborted) {
        setError(
          kind === 'site'
            ? typeof failure === 'object' &&
              failure !== null &&
              'code' in failure &&
              failure.code === 'redaction_open'
              ? 'Review and apply open redactions before exporting this documentation site.'
              : 'The site could not finish. Check the public directory URL, archived guides, missing images, source changes or export limits. Source guides were kept.'
            : kind === 'backup'
              ? 'The selected backup could not finish. A guide may have changed, an image may be missing, or the archive exceeded 256 MB. Source guides were kept.'
              : 'The batch could not finish. Check your connection or permissions. Completed changes were kept.',
        )
        announce(
          kind === 'backup' || kind === 'site'
            ? 'Selected export could not finish. Source guides were kept.'
            : 'Bulk update could not finish. Completed changes were kept.',
        )
      }
    } finally {
      if (job.current === controller) job.current = null
      setBusy(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="app-dialog"
      aria-labelledby="bulk-heading"
      onCancel={cancel}
      onClose={() => {
        if (open) close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void apply()
        }}
      >
        <h2 id="bulk-heading">
          Manage {ids.length} selected {ids.length === 1 ? 'guide' : 'guides'}
        </h2>
        <p>
          Changes keep guide content and saved history. Concurrent edits are
          preserved. If a batch stops, completed changes stay saved.
        </p>
        <ul aria-label="Selected guides">
          {ids.map((id) => (
            <li key={id}>
              {guides.find((guide) => guide.id === id)?.title ?? id}
            </li>
          ))}
        </ul>
        <label className="sd-input">
          <span className="sd-input-label">Action</span>
          <select
            data-sd="library-bulk-action"
            value={kind}
            disabled={busy}
            onChange={(event) => {
              navigate(
                libraryUrl(search, {
                  'bulk-action':
                    event.target.value === 'collection'
                      ? null
                      : event.target.value,
                }),
                true,
              )
              setProgress(null)
              setError(null)
            }}
          >
            <option value="collection">Set collection</option>
            <option value="archive">Archive guides</option>
            <option value="restore">Restore private drafts</option>
            <option value="backup">Export selected backup</option>
            <option value="site">Export selected documentation site</option>
          </select>
        </label>
        {kind === 'site' ? (
          <>
            <Input
              label="Site title (optional)"
              data-sd="library-bulk-site-title"
              maxLength={200}
              value={siteTitle}
              placeholder="Selected guides"
              disabled={busy}
              onChange={(event) =>
                navigate(
                  libraryUrl(search, {
                    'bulk-title': event.target.value || null,
                  }),
                  true,
                )
              }
            />
            <Input
              label="Final public directory URL (optional)"
              data-sd="library-bulk-site-base"
              type="url"
              maxLength={2000}
              value={siteBase}
              disabled={busy}
              onChange={(event) =>
                navigate(
                  libraryUrl(search, {
                    'bulk-base': event.target.value || null,
                  }),
                  true,
                )
              }
            />
            <p>
              Download a read-only site for these guides, with search, local
              images and agent files. Archived guides are excluded; open
              redactions block export. Extract and open index.html offline.
              Downloading does not publish or deploy it.
            </p>
          </>
        ) : kind === 'collection' ? (
          <>
            <Input
              label="Collection"
              data-sd="library-bulk-collection"
              maxLength={80}
              value={collection}
              disabled={busy}
              onChange={(event) =>
                navigate(
                  libraryUrl(search, {
                    'bulk-collection': event.target.value || null,
                  }),
                  true,
                )
              }
            />
            <p>
              Enter a new or existing name. Leave blank to remove these guides
              from their collections.
            </p>
          </>
        ) : (
          <p>
            {kind === 'backup'
              ? 'Download only these guides and their client-redacted images in a portable .stepdoc workspace archive, up to 256 MB. Source guides stay in place. History and credentials are excluded.'
              : kind === 'archive'
                ? 'Archived guides stay under Archived and are skipped in collection/library site exports.'
                : 'Restored guides become private drafts. Publication and replay verification are reset.'}
          </p>
        )}
        {progress ? (
          <p role="status">
            {progress.updated} updated · {progress.skipped} skipped ·{' '}
            {progress.pending} remaining
          </p>
        ) : null}
        {busy && kind === 'backup' ? (
          <p role="status">
            Preparing backup: {prepared} of {ids.length} guides
          </p>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="dialog-actions">
          <Button
            kind="secondary"
            data-sd="library-bulk-cancel"
            onClick={() => {
              cancel()
              dialog.current?.close()
            }}
          >
            {busy ? 'Stop updating' : 'Cancel'}
          </Button>
          <Button
            type="submit"
            data-sd="library-bulk-confirm"
            disabled={busy || !ids.length}
          >
            {kind === 'site'
              ? busy
                ? 'Building site…'
                : 'Download selected site ZIP'
              : busy
                ? kind === 'backup'
                  ? 'Preparing backup…'
                  : 'Updating…'
                : kind === 'backup'
                  ? `Download ${ids.length} guide backup`
                  : `Apply to ${ids.length} guides`}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
