// Domain rejections happen before the requested effect. Keep their wire code
// independent of the UI copy; direct interactions still show the same message.
export class ActionError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable = false,
    readonly cooldownLeft?: number,
  ) {
    super(message)
  }
}
