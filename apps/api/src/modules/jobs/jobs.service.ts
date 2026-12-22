import {
  Global,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import * as Sentry from '@sentry/nestjs';
import { Queue, Worker, type Job } from 'bullmq';
import type Redis from 'ioredis';
import { ENV, type Env } from '../../config/env';
import { REDIS } from '../redis/redis.module';

const QUEUE = 'brewops';
const ATTEMPTS = 5;

type Handler = (data: never, attempt: { number: number; last: boolean }) => Promise<void>;

/**
 * Background jobs on BullMQ (Redis). Jobs only carry ids: the database row is the truth, and a
 * regular sweep picks up rows whose job was lost, so Redis can be emptied without losing work.
 */
@Injectable()
export class JobsService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger('Jobs');
  private readonly handlers = new Map<string, Handler>();
  private readonly schedules = new Map<string, number>();
  private readonly connections: Redis[] = [];
  private readonly queue: Queue;
  private worker?: Worker;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(REDIS) private readonly redis: Redis,
  ) {
    this.queue = new Queue(QUEUE, { connection: this.connect() });
    this.queue.on('error', (error) => this.logger.warn(`Job queue: ${error.message}`));
  }

  /** Call from a constructor, before the worker starts. */
  handle<T>(
    name: string,
    fn: (data: T, attempt: { number: number; last: boolean }) => Promise<void>,
  ): void {
    this.handlers.set(name, fn as Handler);
  }

  /** Runs a handler regularly, on one API instance at a time. */
  every(name: string, ms: number, fn: () => Promise<void>): void {
    this.handlers.set(name, fn);
    this.schedules.set(name, ms);
  }

  /** `id`: the same work isn't queued twice. Never throws: the sweep catches what is missed. */
  async add(name: string, id: string, data: object): Promise<void> {
    try {
      await this.queue.add(name, data, {
        jobId: `${name}-${id}`,
        attempts: ATTEMPTS,
        backoff: { type: 'exponential', delay: this.env.JOB_RETRY_DELAY_MS },
        removeOnComplete: true,
        removeOnFail: true,
      });
    } catch (error) {
      this.logger.warn(`Could not queue ${name}: ${String(error)}`);
    }
  }

  async onApplicationBootstrap(): Promise<void> {
    this.worker = new Worker(QUEUE, (job) => this.run(job), {
      connection: this.connect(),
      concurrency: 5,
    });
    this.worker.on('error', (error) => this.logger.warn(`Job worker: ${error.message}`));
    this.worker.on('failed', (job, error) => {
      this.logger.warn(`${job?.name} failed (try ${job?.attemptsMade}): ${error.message}`);
      if (job && job.attemptsMade >= (job.opts.attempts ?? 1)) Sentry.captureException(error);
    });
    for (const [name, ms] of this.schedules) {
      await this.queue
        .upsertJobScheduler(
          name,
          { every: ms },
          { name, opts: { removeOnComplete: true, removeOnFail: true } },
        )
        .catch((error: unknown) =>
          this.logger.error(`Could not schedule ${name}: ${String(error)}`),
        );
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.worker?.close().catch(() => undefined);
    await this.queue.close().catch(() => undefined);
    for (const connection of this.connections) connection.disconnect();
  }

  private async run(job: Job): Promise<void> {
    const handler = this.handlers.get(job.name);
    if (!handler) return;
    const number = job.attemptsMade + 1;
    await handler(job.data as never, { number, last: number >= (job.opts.attempts ?? 1) });
  }

  private connect(): Redis {
    const connection = this.redis.duplicate({ maxRetriesPerRequest: null });
    connection.on('error', () => undefined); // reported by the queue and worker
    this.connections.push(connection);
    return connection;
  }
}

@Global()
@Module({ providers: [JobsService], exports: [JobsService] })
export class JobsModule {}
