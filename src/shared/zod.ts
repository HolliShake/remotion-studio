import { fromZodError } from 'zod-validation-error';
import { z } from 'zod';
import { ValidationError } from './errors';

/**
 * Parses `value` with `schema` and converts failures into a domain
 * `ValidationError` with readable, field-labeled messages.
 */
export const parseOrThrow = <S extends z.ZodType>(schema: S, value: unknown): z.output<S> => {
  const result = schema.safeParse(value);
  if (!result.success) {
    const formatted = fromZodError(result.error);
    throw new ValidationError(
      formatted.message,
      result.error.issues.map((issue) => ({
        path: issue.path.join('.') || '(root)',
        message: issue.message,
      })),
    );
  }
  return result.data;
};

/** Picks body or query, tolerating FormData entries and JSON bodies. */
export const jsonBody =
  <S extends z.ZodType>(schema: S) =>
  async (request: Request): Promise<z.output<S>> =>
    parseOrThrow(schema, await request.json().catch(() => ({})));

export const query =
  <S extends z.ZodType>(schema: S) =>
  (request: Request): z.output<S> =>
    parseOrThrow(schema, Object.fromEntries(new URL(request.url).searchParams));
