import { z } from 'zod';
import { ValidationError } from './errors';

/** A Zod failure is the caller's mistake: report it as a 400, not a 500. */
export function asValidationError(error: unknown): unknown {
  if (error instanceof z.ZodError) {
    return new ValidationError(error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join(', '));
  }
  return error;
}

/**
 * `schema.partial()` for update bodies, minus the create schema's defaults.
 *
 * Zod 4 applies `.default()` even inside optional fields, so a plain
 * `.partial()` fills every omitted field with its default and the update
 * writes it back: renaming a discount would reset `isActive` and `color`.
 */
export function partialUpdate<T extends z.ZodRawShape>(
  schema: z.ZodObject<T>
): z.ZodObject<{ [K in keyof T]: z.ZodOptional<T[K]> }> {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      field instanceof z.ZodDefault ? field.unwrap() : field,
    ])
  );
  return z.object(shape).partial() as unknown as z.ZodObject<{ [K in keyof T]: z.ZodOptional<T[K]> }>;
}
