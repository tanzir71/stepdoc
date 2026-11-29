import { useEffect, useRef, useState } from 'react'
import { Button, Checkbox } from '@stepdoc/ui'
import type { AiSuggestion } from '@stepdoc/schema/ai'
import { AiClientError } from '@stepdoc/storage/ai'

export function AiReview({
  source,
  disabled = false,
  request,
  apply,
  announce,
}: {
  source: string
  disabled?: boolean
  request: (signal: AbortSignal) => Promise<AiSuggestion[]>
  apply: (selected: number[]) => Promise<boolean>
  announce: (message: string) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const job = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [snapshot, setSnapshot] = useState<string | null>(null)
  const [suggestions, setSuggestions] = useState<AiSuggestion[]>([])
  const [selected, setSelected] = useState<number[]>([])
  const [feedback, setFeedback] = useState('')
  const stale = snapshot !== null && snapshot !== source
  const close = () => {
    job.current?.abort()
    job.current = null
    setBusy(false)
    setSuggestions([])
    setSelected([])
    setSnapshot(null)
    const url = new URL(location.href)
    url.searchParams.delete('ai')
    history.replaceState(null, '', url)
  }
  useEffect(() => {
    if (new URL(location.href).searchParams.get('ai') === 'review')
      dialog.current?.showModal()
    return () => job.current?.abort()
  }, [])
  const inform = (message: string) => {
    setFeedback(message)
    announce(message)
  }
  return (
    <>
      <Button
        kind="secondary"
        size="s"
        data-sd="ai-review-open"
        disabled={disabled}
        onClick={() => {
          setFeedback('')
          setSnapshot(null)
          setSuggestions([])
          setSelected([])
          const url = new URL(location.href)
          url.searchParams.set('ai', 'review')
          history.replaceState(null, '', url)
          dialog.current?.showModal()
        }}
      >
        AI cleanup
      </Button>
      <dialog
        ref={dialog}
        className="app-dialog"
        aria-label="Review AI suggestions"
        onClose={close}
      >
        <h2>Review AI suggestions</h2>
        <p>
          Send redacted step text and target names to your configured provider.
          Screenshots, typed values and replay locators are excluded. Choose
          each change before applying it.
        </p>
        <Button
          data-sd="ai-review-request"
          disabled={busy || disabled}
          onClick={async () => {
            const operation = new AbortController()
            job.current = operation
            setBusy(true)
            setSelected([])
            setSuggestions([])
            setSnapshot(source)
            setFeedback('Requesting suggestions…')
            try {
              const result = await request(operation.signal)
              if (job.current !== operation || operation.signal.aborted) return
              setSuggestions(result)
              inform(
                result.length
                  ? 'Suggestions ready. Select the changes to apply.'
                  : 'No changes suggested.',
              )
            } catch (error) {
              if (!operation.signal.aborted)
                inform(
                  error instanceof AiClientError && error.code === 'disabled'
                    ? 'AI is off or the configuration changed. Configure AI providers on your server, then request again.'
                    : 'AI suggestions are unavailable. Your steps are unchanged. Retry or use local cleanup.',
                )
            } finally {
              if (job.current === operation) {
                job.current = null
                setBusy(false)
              }
            }
          }}
        >
          {busy ? 'Requesting…' : 'Request suggestions'}
        </Button>
        <p role="status" data-sd="ai-review-status">
          {stale
            ? 'The source changed. Request current suggestions before applying.'
            : feedback}
        </p>
        <ul className="cleanup-list capture-cleanup-list">
          {suggestions.map((item, i) => (
            <li key={i}>
              <label>
                <Checkbox
                  aria-label={`${item.kind} steps ${item.steps.join(', ')}: ${item.title}`}
                  data-sd="ai-review-select"
                  checked={selected.includes(i)}
                  disabled={busy || stale || disabled}
                  onChange={(e) =>
                    setSelected((previous) =>
                      e.target.checked
                        ? [...previous, i]
                        : previous.filter((n) => n !== i),
                    )
                  }
                />
                <span>
                  <strong>
                    {item.kind} · Steps {item.steps.join(', ')}: {item.title}
                  </strong>
                  <span>{item.description}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
        <div className="dialog-actions capture-actions">
          <Button
            kind="secondary"
            data-sd="ai-review-cancel"
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </Button>
          <Button
            data-sd="ai-review-apply"
            disabled={disabled || busy || stale || !selected.length}
            onClick={async () => {
              setBusy(true)
              try {
                if (await apply(selected)) {
                  announce('Selected AI suggestions applied.')
                  dialog.current?.close()
                } else
                  inform(
                    'The source changed or could not be saved. Request current suggestions and retry.',
                  )
              } catch {
                inform('Changes could not be applied. Your review is retained.')
              } finally {
                setBusy(false)
              }
            }}
          >
            Apply selected
          </Button>
        </div>
      </dialog>
    </>
  )
}
