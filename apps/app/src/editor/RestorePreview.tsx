import { useState } from 'react'
import { Button } from '@stepdoc/ui'
import type { Guide } from '@stepdoc/schema'
import { humanize } from '../model'

/** Text only: never load historical images while reviewing a restore. */
export function RestorePreview({
  saved,
  current,
}: {
  saved: Guide
  current: Guide
}) {
  const [showAll, setShowAll] = useState(false)
  const currentSteps = new Set(current.steps.map((step) => step.id))
  const savedSteps = new Set(saved.steps.map((step) => step.id))
  const returning = saved.steps.filter(
    (step) => !currentSteps.has(step.id),
  ).length
  const removed = current.steps.filter(
    (step) => !savedSteps.has(step.id),
  ).length
  const visible = showAll ? saved.steps : saved.steps.slice(0, 12)
  return (
    <section aria-label="Saved text preview" data-sd="history-restore-preview">
      <h3>Saved title: {saved.title}</h3>
      <p>{saved.description || 'No saved guide description.'}</p>
      <p>
        Saved collection:{' '}
        {saved.collectionId ? humanize(saved.collectionId) : 'None'}.
      </p>
      <p>
        {saved.steps.length} saved steps. {returning} deleted steps return
        without screenshots. {removed} steps added since this version are
        removed from the current guide.
      </p>
      <ol aria-label="Saved instructions">
        {visible.map((step) => (
          <li key={step.id} data-sd="history-preview-step">
            <h4>{step.title}</h4>
            {step.description ? <p>{step.description}</p> : null}
            {!currentSteps.has(step.id) ? (
              <p>Returns without screenshot.</p>
            ) : null}
          </li>
        ))}
      </ol>
      {!showAll && saved.steps.length > visible.length ? (
        <Button
          kind="secondary"
          data-sd="history-preview-show-all"
          onClick={() => setShowAll(true)}
        >
          Show all {saved.steps.length} saved instructions
        </Button>
      ) : null}
    </section>
  )
}
