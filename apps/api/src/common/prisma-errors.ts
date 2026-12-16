import { ConflictException } from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';

/** A unique index was violated (P2002), e.g. a duplicate role name or email. */
export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** Runs `fn`, turning a unique-index violation into 409 with a readable message. */
export async function conflictOnDuplicate<T>(fn: () => Promise<T>, message: string): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictException(message);
    throw error;
  }
}
