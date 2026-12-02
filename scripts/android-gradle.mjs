import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('../apps/android/', import.meta.url));
const tasks = process.argv[2] === 'check' ? ['testDebugUnitTest', 'assembleDebug'] : ['assembleDebug'];
const windows = process.platform === 'win32';
const executable = windows ? 'cmd.exe' : 'sh';
const args = windows ? ['/d', '/c', 'gradlew.bat', ...tasks] : ['./gradlew', ...tasks];
const result = spawnSync(executable, args, { cwd, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
