import { readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

function check(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir);
    if (entry.isDirectory()) check(path);
    else if (/\.m?js$/.test(entry.name)) {
      const result = spawnSync(process.execPath, ['--input-type=module', '--check'], {
        input: readFileSync(path), encoding: 'utf8',
      });
      if (result.error) throw result.error;
      if (result.status !== 0) {
        console.error(path.pathname, result.stderr);
        process.exit(1);
      }
    }
  }
}

for (const dir of ['../js/', './']) check(new URL(dir, import.meta.url));
console.log('ESM syntax passed');
