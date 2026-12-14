import { resolveHost } from './tenant-host';

describe('resolveHost', () => {
  const base = 'yourapp.com';

  it.each([
    ['demo.yourapp.com', { kind: 'tenant', slug: 'demo' }],
    ['Demo.YourApp.com', { kind: 'tenant', slug: 'demo' }],
    ['brew-house.yourapp.com:443', { kind: 'tenant', slug: 'brew-house' }],
    ['demo.yourapp.com.', { kind: 'tenant', slug: 'demo' }],
    ['admin.yourapp.com', { kind: 'platform' }],
    ['yourapp.com', { kind: 'root' }],
    ['www.yourapp.com', { kind: 'root' }],
    ['api.yourapp.com', { kind: 'unknown' }],
    ['a.b.yourapp.com', { kind: 'unknown' }],
    ['demo.otherapp.com', { kind: 'unknown' }],
    ['yourapp.com.evil.com', { kind: 'unknown' }],
    ['evilyourapp.com', { kind: 'unknown' }],
  ])('%s → %j', (host, expected) => {
    expect(resolveHost(host, base)).toEqual(expected);
  });

  it('works with localhost in development', () => {
    expect(resolveHost('localhost', 'localhost')).toEqual({ kind: 'root' });
    expect(resolveHost('demo.localhost', 'localhost')).toEqual({ kind: 'tenant', slug: 'demo' });
  });
});
