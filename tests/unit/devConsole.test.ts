import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const guardPath = fileURLToPath(
  new URL('../../tools/dev/hide-console.cjs', import.meta.url),
);

describe('development console guard', () => {
  it.skipIf(process.platform !== 'win32')(
    'keeps the guard in descendants launched with a custom environment',
    () => {
      const nestedProcess = [
        "const { spawnSync } = require('node:child_process');",
        "const result = spawnSync(process.execPath, ['-e', ''], { stdio: 'ignore' });",
        'process.exitCode = result.status ?? 1;',
      ].join(' ');
      const childProcess = [
        "const { spawnSync } = require('node:child_process');",
        `const result = spawnSync(process.execPath, ['-e', ${JSON.stringify(nestedProcess)}], {`,
        "  env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, A6_DEV_HIDE_CONSOLE_DEBUG: '1' },",
        "  stdio: 'inherit',",
        '});',
        'process.exitCode = result.status ?? 1;',
      ].join(' ');
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        A6_DEV_HIDE_CONSOLE_DEBUG: '1',
      };
      delete env.NODE_OPTIONS;

      const result = spawnSync(
        process.execPath,
        ['--require', guardPath, '-e', childProcess],
        {
          cwd: path.resolve('.'),
          env,
          encoding: 'utf8',
          windowsHide: true,
        },
      );

      expect(result.status, result.stderr).toBe(0);
      expect(
        result.stderr.match(/\[dev-console\] spawnSync: windowsHide=true/g),
      ).toHaveLength(2);
    },
  );
});
