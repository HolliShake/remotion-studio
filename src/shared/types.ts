/**
 * The actor performing an operation. Every command and query receives it;
 * ownership is always validated against `userId`.
 */
export type Actor = {
  readonly userId: string;
};
