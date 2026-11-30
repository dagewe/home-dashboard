import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
let count = 0;
for (const directory of ['server', 'public', 'scripts', 'tests']) {
  for (const file of readdirSync(directory).filter(file => /\.(mjs|js)$/.test(file))) {
    const result = spawnSync(process.execPath, ['--check', resolve(directory, file)], { stdio: 'inherit' });
    if (result.status !== 0) process.exit(result.status || 1);
    count++;
  }
}
console.log(`Syntax checked ${count} JavaScript modules.`);
