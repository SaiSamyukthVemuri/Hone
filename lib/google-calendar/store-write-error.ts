export class ConnectionWriteError extends Error {
  readonly step: string;
  constructor(step: string) {
    super(`calendar_connection_write_error:${step}`);
    this.name = "ConnectionWriteError";
    this.step = step;
  }
}
