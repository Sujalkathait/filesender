/**
 * Cross-platform helper to copy frontend/dist into api/_frontend_dist
 * so Python wheel/sdist installs include the built SPA assets.
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const srcDist = resolve(rootDir, 'frontend', 'dist');
const dstDist = resolve(rootDir, 'api', '_frontend_dist');

if (!existsSync(srcDist)) {
  console.error('frontend/dist not found — run frontend build first.');
  process.exit(1);
}

rmSync(dstDist, { recursive: true, force: true });
mkdirSync(dstDist, { recursive: true });
cpSync(srcDist, dstDist, { recursive: true });
console.log(`Synced ${srcDist} -> ${dstDist}`);
