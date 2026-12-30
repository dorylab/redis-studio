import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const temp = mkdtempSync('.local-');
try {
    for (const path of [
        'dory.config.json',
        'package.json',
        'package-lock.json',
        'frontend',
        'assets',
        'vite.config.ts',
        'driver',
        'tests',
        'tsconfig.base.json',
        'tsconfig.tooling.json',
    ]) {
        cpSync(path, join(temp, path), { recursive: true });
    }
    const manifest = JSON.parse(readFileSync('dory.manifest.json', 'utf8'));
    manifest.id = 'local.' + manifest.id.slice(5);
    manifest.publisher = 'local';
    writeFileSync(join(temp, 'dory.manifest.json'), JSON.stringify(manifest, null, 4));
    execFileSync('npm', ['run', 'package', '--', '--output', '../dist/local'], { cwd: temp, stdio: 'inherit' });
} finally {
    rmSync(temp, { recursive: true, force: true });
}
