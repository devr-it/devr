import { z } from '@hono/zod-openapi';
import type { Hook } from '@hono/zod-openapi';

/* One error shape for every endpoint: { error: { code, message, fields? } }. */

export const ErrorSchema = z
  .object({
    error: z.object({
      code: z.string(),
      message: z.string(),
      fields: z.record(z.string(), z.array(z.string())).optional(),
    }),
  })
  .openapi('Error');

export type ApiError = z.infer<typeof ErrorSchema>;

// Invalid input becomes a 400 with the message for each field.
export const validationHook: Hook<any, any, any, any> = (result, c) => {
  if (!result.success) {
    const flat = result.error.flatten();

    return c.json(
      {
        error: {
          code: 'invalid_request',
          message: flat.formErrors[0] ?? 'Check the highlighted fields',
          fields: flat.fieldErrors as Record<string, string[]>,
        },
      } satisfies ApiError,
      400,
    );
  }
};
