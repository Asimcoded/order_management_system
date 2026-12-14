import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import type { Request, Response } from 'express';

interface ErrorBody {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId?: string;
  details?: unknown;
}

/**
 * One error format for every endpoint. Unexpected errors never leak stack traces or
 * internal messages to clients; they are logged and sent to Sentry (when configured).
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger('Exceptions');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const res = http.getResponse<Response>();
    const req = http.getRequest<Request & { id?: unknown }>();
    const requestId = req.id ? String(req.id) : undefined;

    let body: ErrorBody;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const response = exception.getResponse();
      const payload =
        typeof response === 'string' ? { message: response } : (response as Partial<ErrorBody>);
      body = {
        statusCode: status,
        error: payload.error ?? HttpStatus[status] ?? 'Error',
        message: payload.message ?? exception.message,
        details: payload.details,
        requestId,
      };
      if (status >= 500) this.report(exception, req);
    } else {
      body = {
        statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
        error: 'Internal Server Error',
        message: 'Something went wrong. Please try again.',
        requestId,
      };
      this.report(exception, req);
    }

    res.status(body.statusCode).json(body);
  }

  private report(exception: unknown, req: Request): void {
    this.logger.error(
      { err: exception, method: req.method, url: req.originalUrl },
      exception instanceof Error ? exception.message : 'Unhandled exception',
    );
    Sentry.captureException(exception);
  }
}
