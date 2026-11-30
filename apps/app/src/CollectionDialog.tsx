import { useEffect, useRef, useState } from 'react'
import { Button, Input } from '@stepdoc/ui'
import { getStorage, changed } from './repository'
import { humanize, libraryUrl } from './model'
import { collectionName } from './editor/recovery'
import { moveCollection, type CollectionMove } from './collections'
import { navigate } from './navigation'
import { useActivity } from './activity'

export function CollectionDialog({
  source,
  search,
}: {
  source: string | null
  search: string
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<CollectionMove | null>(null)
  const announce = useActivity()
  useEffect(() => {
    setName(source ? humanize(source) : '')
    setError(null)
    setProgress(null)
    if (source) dialog.current?.showModal()
    else dialog.current?.close()
    return () => {
      job.current?.abort()
    }
  }, [source])
  const close = (target?: string | null) => {
    const current = new URLSearchParams(search).get('collection')
    navigate(
      libraryUrl(search, {
        'manage-collection': null,
        ...(target !== undefined && current === source
          ? { collection: target }
          : {}),
      }),
      true,
    )
  }
  const cancel = () => {
    job.current?.abort()
    if (busy)
      announce(
        'Collection update stopped. Completed moves were kept; retry updates the remaining members.',
      )
  }
  async function apply(ungroup: boolean) {
    if (!source || job.current) return
    const target = ungroup ? null : collectionName(name)
    if (!ungroup && !target) {
      setError('Enter a collection name.')
      return
    }
    if (target === source) {
      close()
      return
    }
    const controller = new AbortController()
    job.current = controller
    setBusy(true)
    setError(null)
    try {
      const adapter = await getStorage()
      const result = await moveCollection(adapter, source, target, {
        signal: controller.signal,
        progress: setProgress,
      })
      if (result.updated) changed()
      if (controller.signal.aborted) return
      setProgress(result)
      if (result.pending) {
        const message = `${result.updated} guides updated; ${result.pending} still need attention. Saved changes were kept. Retry to update the remaining guides.`
        setError(message)
        announce(message)
      } else {
        announce(
          `${result.updated} guides ${ungroup ? 'ungrouped' : 'moved to ' + humanize(target!)}. Their content and history were kept.`,
        )
        close(target)
      }
    } catch {
      if (!controller.signal.aborted) {
        setError(
          'The collection could not be updated. Check your connection or permissions. Collections over 500 guides need individual moves.',
        )
        announce('Collection update could not finish. Saved changes were kept.')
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
      aria-labelledby="collection-manage-heading"
      onCancel={cancel}
      onClose={() => {
        if (source) close()
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          void apply(false)
        }}
      >
        <h2 id="collection-manage-heading">
          Manage {source ? humanize(source) : 'collection'}
        </h2>
        <p>
          Rename this group, or ungroup its guides. Their content and history
          stay intact. If a save fails, completed moves are kept and you can
          retry the remaining guides. Using an existing name combines the
          groups.
        </p>
        <Input
          label="Collection name"
          value={name}
          maxLength={80}
          data-sd="collection-name"
          disabled={busy}
          onChange={(event) => setName(event.target.value)}
        />
        {progress ? (
          <p role="status">
            {progress.updated} of {progress.total} guides updated
            {busy ? '…' : '.'}
          </p>
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        <div className="dialog-actions">
          <Button
            kind="secondary"
            data-sd="collection-cancel"
            onClick={() => {
              cancel()
              dialog.current?.close()
            }}
          >
            {busy ? 'Stop updating' : 'Cancel'}
          </Button>
          <Button
            kind="ghost"
            data-sd="collection-ungroup"
            disabled={busy}
            onClick={() => {
              void apply(true)
            }}
          >
            Ungroup guides
          </Button>
          <Button type="submit" data-sd="collection-rename" disabled={busy}>
            {busy ? 'Updating…' : 'Save name'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}
