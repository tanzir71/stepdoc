import { describe, expect, it, vi } from 'vitest'
import { PendingReplies } from './pending-replies'

describe('native asynchronous response lifetime', () => {
  it('retains a reply until durable work completes without acknowledging early or retrying', async () => {
    const replies = new PendingReplies(),
      respond = vi.fn()
    let commit!: () => void
    const operation = new Promise<void>((resolve) => {
      commit = resolve
    }).then(() => respond({ ok: true }))
    expect(replies.hold(respond, operation)).toBe(operation)
    expect(replies.size).toBe(1)
    expect(respond).not.toHaveBeenCalled()
    commit()
    await operation
    expect(respond).toHaveBeenCalledExactlyOnceWith({ ok: true })
    expect(replies.size).toBe(0)
  })

  it('releases failed work while preserving its error and leaving response policy to the caller', async () => {
    const replies = new PendingReplies(),
      respond = vi.fn()
    const failure = new Error('Operation failed')
    const operation = Promise.reject(failure)
    await expect(replies.hold(respond, operation)).rejects.toBe(failure)
    expect(replies.size).toBe(0)
    expect(respond).not.toHaveBeenCalled()
  })

  it('releases a closed reader independently without dropping another pending reply', async () => {
    const replies = new PendingReplies()
    const closed = new Error('Reader closed')
    const firstReply = vi.fn(() => {
        throw closed
      }),
      secondReply = vi.fn()
    let finishFirst!: () => void, finishSecond!: () => void
    const first = new Promise<void>((resolve) => {
      finishFirst = resolve
    }).then(() => firstReply())
    const second = new Promise<void>((resolve) => {
      finishSecond = resolve
    }).then(() => secondReply({ ok: true }))
    replies.hold(firstReply, first)
    replies.hold(secondReply, second)
    expect(replies.size).toBe(2)
    finishFirst()
    await expect(first).rejects.toBe(closed)
    expect(replies.size).toBe(1)
    expect(secondReply).not.toHaveBeenCalled()
    finishSecond()
    await second
    expect(secondReply).toHaveBeenCalledExactlyOnceWith({ ok: true })
    expect(replies.size).toBe(0)
  })
})
