import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const retiredWebContracts = ['browse-controls', 'catalog-client', 'detail-media', 'title-translation'];

export default defineConfig({
  resolve: {
    alias: retiredWebContracts.map(name => ({
      find: `../src/app/mobile/${name}.js`,
      replacement: fileURLToPath(new URL(`./packages/shared-fixtures/legacy-web/${name}.js`, import.meta.url)),
    })),
  },
  test: {
    pool: process.platform === 'win32' ? 'threads' : 'forks',
    include: ['tests/**/*.test.js', 'apps/extension/tests/**/*.test.js'],
    environment: 'node',
  }
});
