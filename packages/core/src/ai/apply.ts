import { stepSchema, type Step } from '@stepdoc/schema'
import type { AiSuggestions } from '@stepdoc/schema/ai'
import { prepareAiRewrite, validateAiSuggestions } from './context'

/** Apply explicitly selected, validated prose proposals to the exact retained source. */
export function applyAiSuggestions(
  steps: readonly Step[],
  result: AiSuggestions,
  selected: readonly number[],
) {
  const prepared = prepareAiRewrite(steps)
  const proposals = validateAiSuggestions(result, prepared.context).suggestions
  if (
    new Set(selected).size !== selected.length ||
    selected.some((n) => !Number.isInteger(n) || !proposals[n])
  )
    throw new Error('Review changed')
  const rows = steps.map((step) => ({
    step: stepSchema.parse(step),
    sourceId: step.id,
  }))
  for (const n of selected) {
    const proposal = proposals[n]!
    const ids = proposal.steps.map((ordinal) => prepared.stepIds[ordinal - 1]!)
    const at = rows.findIndex((row) => row.step.id === ids[0])
    if (at < 0) throw new Error('Review changed')
    const row = rows[at]!
    if (proposal.kind === 'rewrite')
      row.step = {
        ...row.step,
        title: proposal.title,
        description: proposal.description,
      }
    else if (proposal.kind === 'merge') {
      row.step = stepSchema.parse({
        id: row.step.id,
        index: row.step.index,
        type: 'manual',
        title: proposal.title,
        description: proposal.description,
        screenshot: row.step.screenshot,
        click: row.step.click,
        edits: row.step.edits,
        redactions: row.step.redactions,
        notes:
          rows
            .slice(at, at + ids.length)
            .map((r) => r.step.notes ?? '')
            .filter(Boolean)
            .join('\n') || undefined,
      })
      rows.splice(at + 1, ids.length - 1)
    } else {
      if (rows.length >= 500) throw new Error('Step limit')
      rows.splice(at + 1, 0, {
        sourceId: row.sourceId,
        step: stepSchema.parse({
          id: crypto.randomUUID(),
          index: at + 2,
          type: 'assert',
          action: 'assert',
          title: proposal.title,
          description: proposal.description,
          expect: row.step.expect,
          url: row.step.url,
          screenshot: row.step.screenshot,
          click: row.step.click,
          edits: row.step.edits,
          redactions: row.step.redactions,
        }),
      })
    }
  }
  return rows.map((row, i) => ({
    ...row,
    step: stepSchema.parse({ ...row.step, index: i + 1 }),
  }))
}
