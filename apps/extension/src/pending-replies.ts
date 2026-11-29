/** Keep native response callbacks reachable until their asynchronous work settles. */
export class PendingReplies {
  #pending = new Map<Promise<unknown>, (value: unknown) => void>()

  get size() {
    return this.#pending.size
  }

  hold<T>(
    respond: (value: unknown) => void,
    operation: Promise<T>,
  ): Promise<T> {
    this.#pending.set(operation, respond)
    const release = () => {
      this.#pending.delete(operation)
    }
    // Observe both outcomes without changing the original response or rejection.
    void operation.then(release, release)
    return operation
  }
}
