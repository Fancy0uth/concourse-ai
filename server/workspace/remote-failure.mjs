export class RemoteFailure extends Error {
  constructor(message, retry = false, pending = false) {
    super(message);
    this.retry = retry;
    this.pending = pending;
  }
}
