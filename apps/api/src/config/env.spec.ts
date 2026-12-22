import { InvalidEnvironmentError, loadEnv } from './env';

const valid = {
  BASE_DOMAIN: 'yourapp.com',
  DATABASE_URL: 'postgresql://app:pw@localhost:5433/brewops',
  REDIS_URL: 'redis://localhost:6379',
  JWT_ACCESS_SECRET: 'x'.repeat(32),
};

describe('loadEnv (TC-DEP-11)', () => {
  it('accepts a minimal valid configuration and applies defaults', () => {
    const env = loadEnv(valid);
    expect(env.API_PORT).toBe(4000);
    expect(env.NODE_ENV).toBe('development');
    expect(env.CORS_ORIGINS).toEqual([]);
    expect(env.SENTRY_DSN).toBeUndefined();
  });

  it('splits CORS origins', () => {
    expect(
      loadEnv({ ...valid, CORS_ORIGINS: 'http://a.test, http://b.test,' }).CORS_ORIGINS,
    ).toEqual(['http://a.test', 'http://b.test']);
  });

  it('refuses to start with a clear message naming the missing variable', () => {
    const { DATABASE_URL: _omit, ...missing } = valid;
    expect(() => loadEnv(missing)).toThrow(InvalidEnvironmentError);
    expect(() => loadEnv(missing)).toThrow(/DATABASE_URL/);
  });

  it('rejects a short JWT secret and defaults to secure cookies', () => {
    expect(() => loadEnv({ ...valid, JWT_ACCESS_SECRET: 'short' })).toThrow(/JWT_ACCESS_SECRET/);
    expect(loadEnv(valid).COOKIE_SECURE).toBe(true);
    expect(loadEnv({ ...valid, COOKIE_SECURE: 'false' }).COOKIE_SECURE).toBe(false);
  });

  it('never uses the payment simulator in production', () => {
    const simulated = { ...valid, RAZORPAY_API_URL: 'http://localhost:4010' };
    expect(loadEnv(simulated).RAZORPAY_API_URL).toBe('http://localhost:4010');
    expect(() => loadEnv({ ...simulated, NODE_ENV: 'production' })).toThrow(/simulator/);
    expect(loadEnv({ ...valid, NODE_ENV: 'production' }).RAZORPAY_API_URL).toBe(
      'https://api.razorpay.com',
    );
  });

  it('rejects a malformed database URL', () => {
    expect(() => loadEnv({ ...valid, DATABASE_URL: 'mysql://x' })).toThrow(/postgresql/);
  });
});
