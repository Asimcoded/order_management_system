import { BadRequestException, PipeTransform } from '@nestjs/common';
import { z, type ZodType } from 'zod';

/**
 * Validates a request body/query/param with a Zod schema from @brewops/shared, so the
 * browser, POS and API share exactly the same rules.
 *
 *   @Post() create(@Body(new ZodValidationPipe(createOrderSchema)) body: CreateOrderInput) {}
 */
export class ZodValidationPipe<T extends ZodType> implements PipeTransform<unknown, z.infer<T>> {
  constructor(private readonly schema: T) {}

  transform(value: unknown): z.infer<T> {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new BadRequestException({
        error: 'Validation failed',
        message: result.error.issues.map((issue) =>
          issue.path.length ? `${issue.path.join('.')}: ${issue.message}` : issue.message,
        ),
        details: z.flattenError(result.error),
      });
    }
    return result.data;
  }
}
