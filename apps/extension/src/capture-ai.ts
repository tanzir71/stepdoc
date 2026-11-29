import { captureAiCommandSchema, type AiSuggestions } from '@stepdoc/schema/ai'
import {
  prepareAiRewrite,
  validateAiSuggestions,
  applyAiSuggestions,
} from '@stepdoc/core/ai'
import { AiClient } from '@stepdoc/storage/ai'
import type { LegacyStorage } from './background'
import type { ConnectionVault } from './connection-vault'

type Snapshot = {
  id: string
  sessionId: string
  revision: number
  generation: string
  expires: number
  suggestions: AiSuggestions
}
export class CaptureAi {
  #snapshot?: Snapshot
  #pending?: { id: string; controller: AbortController }
  constructor(
    private readonly deps: {
      read: (images?: boolean) => Promise<LegacyStorage>
      write: (patch: Partial<LegacyStorage>) => Promise<void>
      mutate: (work: () => Promise<void>) => Promise<void>
      vault: ConnectionVault
    },
  ) {}
  private require(state: LegacyStorage, session: string, revision: number) {
    const review = state.captureReview
    if (
      state.captureSessionId !== session ||
      (review?.revision ?? 0) !== revision ||
      review?.phase !== 'review' ||
      review.savedId ||
      review.remoteSaved ||
      review.remoteAttempt
    )
      throw new Error('Review changed')
  }
  async handle(input: unknown) {
    const command = captureAiCommandSchema.parse(input)
    if (command.type === 'AI_CAPTURE_CANCEL') {
      if (this.#pending?.id === command.jobId) {
        this.#pending.controller.abort()
        this.#pending = undefined
      }
      if (this.#snapshot?.id === command.jobId) this.#snapshot = undefined
      return { ok: true }
    }
    const state = await this.deps.read()
    this.require(state, command.sessionId, command.revision)
    const vault = await this.deps.vault.read(),
      connection = vault.connection
    if (!connection || connection.status === 'revoked')
      throw new Error('Pair a server')
    if (command.type === 'AI_CAPTURE_APPLY') {
      const snapshot = this.#snapshot
      if (
        !snapshot ||
        snapshot.id !== command.jobId ||
        snapshot.sessionId !== command.sessionId ||
        snapshot.revision !== command.revision ||
        snapshot.generation !== vault.generation ||
        snapshot.expires < Date.now()
      )
        throw new Error('Review changed')
      const imagesChanged = command.selected.some(
        (index) => snapshot.suggestions.suggestions[index]?.kind !== 'rewrite',
      )
      await this.deps.mutate(async () => {
        const current = await this.deps.read(imagesChanged)
        this.require(current, snapshot.sessionId, snapshot.revision)
        if ((await this.deps.vault.read()).generation !== snapshot.generation)
          throw new Error('Connection changed')
        const steps = current.capturedSteps ?? [],
          images = current.steps ?? []
        if (imagesChanged && steps.length !== images.length)
          throw new Error('Incomplete capture')
        const rows = applyAiSuggestions(
          steps,
          snapshot.suggestions,
          command.selected,
        )
        await this.deps.write({
          capturedSteps: rows.map((row) => row.step),
          ...(imagesChanged
            ? {
                steps: rows.map(
                  (row) =>
                    images[
                      steps.findIndex((step) => step.id === row.sourceId)
                    ]!,
                ),
              }
            : {}),
          captureReview: {
            ...current.captureReview!,
            revision: snapshot.revision + 1,
          },
        })
      })
      this.#snapshot = undefined
      return { ok: true }
    }
    this.#pending?.controller.abort()
    this.#snapshot = undefined
    const operation = {
      id: command.jobId,
      controller: new AbortController(),
    }
    this.#pending = operation
    const prepared = prepareAiRewrite(state.capturedSteps ?? [])
    try {
      const client = new AiClient(connection.server, async () => {
        const current = await this.deps.vault.read()
        if (
          current.generation !== vault.generation ||
          current.connection?.deviceId !== connection.deviceId
        )
          throw new Error('Connection changed')
        return current.connection.token
      })
      const suggestions = validateAiSuggestions(
        await client.rewrite(prepared.context, operation.controller.signal),
        prepared.context,
      )
      this.require(await this.deps.read(), command.sessionId, command.revision)
      if (
        this.#pending !== operation ||
        operation.controller.signal.aborted ||
        (await this.deps.vault.read()).generation !== vault.generation
      )
        throw new Error('Cancelled')
      this.#snapshot = {
        id: command.jobId,
        sessionId: command.sessionId,
        revision: command.revision,
        generation: vault.generation,
        expires: Date.now() + 300000,
        suggestions,
      }
      return { ok: true, suggestions: suggestions.suggestions }
    } finally {
      if (this.#pending === operation) this.#pending = undefined
    }
  }
}
