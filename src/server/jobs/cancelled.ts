/** Thrown when a job is cancelled through /api/jobs/:id/cancel or by a timeout. */
export class JobCancelledError extends Error {
  constructor() {
    super('The job was cancelled.');
    this.name = 'JobCancelledError';
  }
}

export const isJobCancelledError = (error: unknown): error is JobCancelledError =>
  error instanceof JobCancelledError;
