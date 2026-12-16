import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { ACCESS_KEY } from './access.decorators';

/** Every *.controller.ts / *.module.ts under src that may declare controllers. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : sourceFiles(path);
    return /\.(controller|module)\.ts$/.test(name) ? [path] : [];
  });
}

/**
 * TC-RBAC-06 / TC-SEC-07: every route must say who may call it (@Public, @Authenticated,
 * @RequirePermissions or @Access). A new endpoint without one fails CI, naming the route.
 */
describe('route access rules', () => {
  const srcDir = join(__dirname, '../..');
  const routes: { name: string; hasRule: boolean }[] = [];

  for (const file of sourceFiles(srcDir)) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const exported = require(file) as Record<string, unknown>;
    for (const value of Object.values(exported)) {
      if (typeof value !== 'function' || Reflect.getMetadata(PATH_METADATA, value) === undefined)
        continue;
      if (!Reflect.hasMetadata('__controller__', value)) continue;
      const classRule = Reflect.getMetadata(ACCESS_KEY, value);
      const proto = (value as { prototype: object }).prototype;
      for (const key of Object.getOwnPropertyNames(proto)) {
        const handler = (proto as Record<string, unknown>)[key];
        if (key === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) === undefined) continue;
        routes.push({
          name: `${relative(srcDir, file)} → ${value.name}.${key}`,
          hasRule: !!(Reflect.getMetadata(ACCESS_KEY, handler) ?? classRule),
        });
      }
    }
  }

  it('finds the application routes', () => {
    expect(routes.length).toBeGreaterThan(30);
  });

  it('has an access rule on every route', () => {
    expect(routes.filter((r) => !r.hasRule).map((r) => r.name)).toEqual([]);
  });
});
