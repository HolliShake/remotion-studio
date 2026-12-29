/**
 * A deterministic failure (rejected credential, render preflight): another
 * automatic attempt cannot succeed and would only spend time or credit.
 */
export class NonRetryableJobError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'NonRetryableJobError';
  }
}
