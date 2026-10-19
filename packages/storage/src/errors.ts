export type StorageErrorCode = "ASYNC_TRANSACTION" | "SCHEMA_TOO_NEW" | "INVALID_MIGRATIONS" | "STALE_WRITE" | "DUPLICATE";

export class StorageError extends Error {
  constructor(
    readonly code: StorageErrorCode,
    message: string,
  ) {
    super(message);
  }
}
