import { useEffect, useRef, useState, type RefObject } from 'react'
import { Button, Input } from '@stepdoc/ui'
import type { GuideInput } from '@stepdoc/schema'
import { StorageError } from '@stepdoc/storage'
import { getStorage, changed } from './repository'
import { importGuide, libraryUrl, manualGuide } from './model'
import { importedGuide } from './imports'
import { navigate } from './navigation'
import { routeLocation } from './app-url'
import { useActivity } from './activity'
import type { ParsedBundle } from './exports/client'

type PendingImport =
  | { kind: 'json'; guide: GuideInput }
  | { kind: 'bundle'; bundle: ParsedBundle }
  | { kind: 'workspace'; bundles: ParsedBundle[] }

export function CreateDialog({
  dialog,
}: {
  dialog: RefObject<HTMLDialogElement | null>
}) {
  const [title, setTitle] = useState('')
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const announce = useActivity()
  return (
    <dialog
      ref={dialog}
      className="app-dialog"
      aria-labelledby="create-heading"
      onClose={() => {
        setError(null)
        if (
          routeLocation().pathname === '/' &&
          routeLocation().searchParams.get('create') === '1'
        )
          navigate(libraryUrl(routeLocation().search, { create: null }), true)
      }}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          if (busy) return
          setBusy(true)
          setError(null)
          const collectionId = routeLocation().searchParams.get('collection')
          void getStorage()
            .then((adapter) =>
              adapter.createGuide({
                ...manualGuide(title, instruction),
                collectionId,
              }),
            )
            .then((guide) => {
              changed()
              setTitle('')
              setInstruction('')
              dialog.current?.close()
              announce('Guide created in this workspace.')
              navigate(`/g/${guide.id}`)
            })
            .catch(() => {
              setError('The guide could not be saved. Your text is still here.')
              announce('Guide could not be saved.')
            })
            .finally(() => setBusy(false))
        }}
      >
        <div className="dialog-header">
          <h2 id="create-heading">Create a guide</h2>
        </div>
        <p>Start with a title and your first instruction.</p>
        <Input
          data-sd="guide-create-title"
          label="Guide title"
          required
          maxLength={200}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          autoFocus
        />
        <Input
          data-sd="guide-create-instruction"
          label="First instruction"
          required
          maxLength={1000}
          value={instruction}
          onChange={(event) => setInstruction(event.target.value)}
        />
        {error ? (
          <p role="alert" className="form-error">
            {error}
          </p>
        ) : null}
        <div className="dialog-actions">
          <Button
            data-sd="guide-create-cancel"
            kind="ghost"
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </Button>
          <Button
            data-sd="guide-create-submit"
            type="submit"
            disabled={busy || !title.trim() || !instruction.trim()}
          >
            {busy ? 'Saving…' : 'Create guide'}
          </Button>
        </div>
      </form>
    </dialog>
  )
}

export function ImportControl() {
  const file = useRef<HTMLInputElement>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const [pending, setPending] = useState<PendingImport | null>(null)
  const [showAllImports, setShowAllImports] = useState(false)
  const [busy, setBusy] = useState(false)
  const announce = useActivity()
  const job = useRef<AbortController | null>(null)
  const restored = useRef(0)
  const [progress, setProgress] = useState<{
    completed: number
    total: number
  } | null>(null)
  useEffect(() => () => job.current?.abort(), [])
  const cancel = () => {
    job.current?.abort()
    if (busy)
      announce(
        restored.current
          ? `Import cancelled. ${restored.current} workspace copies completed. Existing guides were kept.`
          : 'Import cancelled. Existing guides were kept.',
      )
    dialog.current?.close()
    setPending(null)
  }
  const save = async (
    input: PendingImport,
    copy = false,
    current?: AbortController,
  ) => {
    if (!current && job.current) return
    const controller = current ?? new AbortController()
    job.current = controller
    setBusy(true)
    restored.current = 0
    try {
      const adapter = await getStorage()
      if (controller.signal.aborted) return
      if (input.kind === 'workspace') {
        const { saveBundle } = await import('./exports/client')
        setProgress({ completed: 0, total: input.bundles.length })
        for (const bundle of input.bundles) {
          controller.signal.throwIfAborted()
          await saveBundle(adapter, bundle, true, controller.signal)
          restored.current++
          setProgress({
            completed: restored.current,
            total: input.bundles.length,
          })
        }
      } else if (input.kind === 'bundle') {
        const { saveBundle } = await import('./exports/client')
        await saveBundle(adapter, input.bundle, copy, controller.signal)
      } else {
        const saved = await adapter.createGuide(
          importedGuide(input.guide, { copy }),
        )
        if (controller.signal.aborted) {
          await adapter.deleteGuide(saved.id)
          return
        }
      }
      if (controller.signal.aborted) return
      if (input.kind !== 'workspace') changed()
      dialog.current?.close()
      setPending(null)
      announce(
        input.kind === 'workspace'
          ? `Workspace restored: ${restored.current} guide ${restored.current === 1 ? 'copy' : 'copies'}. Existing guides were kept.`
          : input.kind === 'bundle'
            ? 'Guide and redacted images imported in this workspace.'
            : input.guide.steps.some((step) => step.screenshot)
              ? 'Guide data imported without image files. Use a .stepdoc bundle to include images.'
              : 'Guide imported in this workspace.',
      )
    } catch (error) {
      if (controller.signal.aborted) return
      if (input.kind === 'workspace')
        announce(
          `Workspace restore stopped after ${restored.current} of ${input.bundles.length} confirmed copies. Existing guides were kept. Check the library before retrying.`,
        )
      else if (
        !copy &&
        error instanceof StorageError &&
        error.code === 'conflict'
      ) {
        setPending(input)
        dialog.current?.showModal()
      } else
        announce(
          'The guide could not be imported. Existing guides were kept. Check the library before retrying.',
        )
    } finally {
      if (input.kind === 'workspace' && restored.current) changed()
      if (job.current === controller) {
        job.current = null
        setBusy(false)
      }
    }
  }
  return (
    <>
      <Button
        data-sd="library-import"
        kind="secondary"
        icon="upload"
        disabled={busy}
        onClick={() => file.current?.click()}
      >
        {busy ? 'Importing…' : 'Import'}
      </Button>
      {busy ? (
        <Button
          kind="ghost"
          size="s"
          data-sd="library-import-stop"
          onClick={cancel}
        >
          Cancel import
        </Button>
      ) : null}
      {busy && progress ? (
        <p role="status" data-sd="library-import-progress">
          Restoring workspace: {progress.completed} of {progress.total} guide
          copies completed.
        </p>
      ) : null}
      <input
        ref={file}
        className="sd-sr-only"
        type="file"
        accept=".json,.stepdoc,application/json,application/vnd.stepdoc+zip"
        aria-label="Import guide JSON or StepDoc bundle"
        data-sd="library-import-file"
        disabled={busy}
        onChange={(event) => {
          const input = event.currentTarget
          const selected = input.files?.[0]
          input.value = ''
          if (!selected) return
          if (job.current) return
          const bundle =
            selected.name.toLowerCase().endsWith('.stepdoc') ||
            selected.type === 'application/vnd.stepdoc+zip'
          if (selected.size > (bundle ? 256 : 8) * 1024 * 1024) {
            announce(
              bundle
                ? 'Choose a StepDoc bundle smaller than 256 MB.'
                : 'Choose a guide JSON file smaller than 8 MB.',
            )
            return
          }
          setBusy(true)
          setProgress(null)
          restored.current = 0
          const controller = new AbortController()
          job.current = controller
          const finished = () => {
            if (job.current === controller) {
              job.current = null
              setBusy(false)
            }
          }
          if (bundle) {
            announce('Checking the local bundle and its image hashes…')
            void import('./exports/client')
              .then(({ parsePortable }) =>
                parsePortable(selected, controller.signal),
              )
              .then(({ bundle, workspace }) => {
                if (controller.signal.aborted) return
                if (workspace) {
                  setShowAllImports(false)
                  setPending({ kind: 'workspace', bundles: workspace })
                  dialog.current?.showModal()
                  return
                }
                return save(
                  { kind: 'bundle', bundle: bundle! },
                  false,
                  controller,
                )
              })
              .catch(() => {
                if (controller.signal.aborted) return
                announce(
                  'This bundle could not be imported. Existing guides were kept.',
                )
              })
              .finally(finished)
            return
          }
          void selected
            .text()
            .then((text) => {
              if (controller.signal.aborted) return
              const guide = importGuide(text)
              if (!guide) {
                announce('This file is not a valid guide@1 document.')
                return
              }
              return save({ kind: 'json', guide }, false, controller)
            })
            .catch(() => {
              if (controller.signal.aborted) return
              announce('The import file could not be read.')
            })
            .finally(finished)
        }}
      />
      <dialog
        ref={dialog}
        className="app-dialog"
        aria-labelledby="import-heading"
        onCancel={(event) => {
          event.preventDefault()
          cancel()
        }}
      >
        <h2 id="import-heading">
          {pending?.kind === 'workspace'
            ? 'Restore workspace archive'
            : 'This guide is already in your library'}
        </h2>
        {pending?.kind === 'workspace' ? (
          <>
            <p>
              {pending.bundles.length}{' '}
              {pending.bundles.length === 1 ? 'guide' : 'guides'} ·{' '}
              {pending.bundles.reduce(
                (total, bundle) => total + bundle.guide.steps.length,
                0,
              )}{' '}
              steps ·{' '}
              {pending.bundles.reduce(
                (total, bundle) => total + Object.keys(bundle.assets).length,
                0,
              )}{' '}
              step images.
            </p>
            <p>
              Restore these as private, unverified copies. Existing guides stay
              in place. Saved version history and credentials are not included.
              Confirm to start restoring.
            </p>
            <ul aria-label="Guides in archive">
              {(showAllImports
                ? pending.bundles
                : pending.bundles.slice(0, 12)
              ).map((bundle, index) => (
                <li key={index}>
                  {bundle.guide.title} · {bundle.guide.steps.length} steps
                </li>
              ))}
            </ul>
            {!showAllImports && pending.bundles.length > 12 ? (
              <Button
                kind="secondary"
                data-sd="library-import-show-all"
                onClick={() => setShowAllImports(true)}
              >
                Show all {pending.bundles.length} guides
              </Button>
            ) : null}
          </>
        ) : (
          <p>
            Keep the saved guide and import this file as a separate private
            copy.
          </p>
        )}
        <div className="dialog-actions">
          <Button data-sd="library-import-cancel" kind="ghost" onClick={cancel}>
            Cancel
          </Button>
          <Button
            data-sd={
              pending?.kind === 'workspace'
                ? 'library-import-workspace-confirm'
                : 'library-import-copy'
            }
            disabled={
              busy || (pending?.kind === 'workspace' && !pending.bundles.length)
            }
            onClick={() => {
              if (pending) void save(pending, true)
            }}
          >
            {pending?.kind === 'workspace'
              ? `Restore ${pending.bundles.length} private ${pending.bundles.length === 1 ? 'copy' : 'copies'}`
              : 'Import as a copy'}
          </Button>
        </div>
      </dialog>
    </>
  )
}
