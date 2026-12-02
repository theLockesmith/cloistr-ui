import { describe, expect, it } from 'vitest';

/**
 * runtimeConfig fails closed: a getter throws when /config.js has no value.
 * That must happen when a component that needs the value renders, never when
 * the package is imported, or every consuming app's unit tests (no window, no
 * config) and any page that imports before /config.js has run would crash.
 * BackendAuthProvider used to read getSignerUrl() into a module-level constant.
 */
describe('importing @cloistr/ui without a runtime config', () => {
  it('does not throw', async () => {
    delete (globalThis as any).window;
    await expect(import('../index.js')).resolves.toBeDefined();
  });
});
