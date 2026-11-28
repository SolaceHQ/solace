/** Typed data-source errors so the UI can explain failures precisely. */
export type DataErrorCode =
  | "RATE_LIMITED"
  | "TIMEOUT"
  | "UPSTREAM_ERROR"
  | "NOT_FOUND"
  | "INVALID_INPUT"
  | "RANGE_TOO_LARGE"
  | "UNAVAILABLE"
  | "REQUEST_TOO_EXPENSIVE"
  | "UPSTREAM_BUSY"
  | "EXECUTION_REVERTED";

export class DataSourceError extends Error {
  constructor(
    public readonly code: DataErrorCode,
    message: string,
    public readonly source: string,
    public readonly status = 502,
  ) {
    super(message);
    this.name = "DataSourceError";
  }
}

export function isDataSourceError(e: unknown): e is DataSourceError {
  return e instanceof DataSourceError;
}
