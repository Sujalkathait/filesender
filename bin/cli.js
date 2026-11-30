#!/usr/bin/env node
/**
 * FileShare P2P CLI Launcher
 * Starts the lightweight WebRTC signaling & static SPA server with zero file storage.
 */
import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const entryScript = resolve(rootDir, 'api', 'index.py');
const args = process.argv.slice(2);

const pythonCmd = process.platform === 'win32' ? 'python' : 'python3';

const child = spawn(pythonCmd, [entryScript, ...args], {
  cwd: rootDir,
  stdio: 'inherit'
});

child.on('error', (err) => {
  console.error(`Failed to start FileShare server (${pythonCmd}):`, err.message);
  process.exit(1);
});

child.on('exit', (code) => {
  process.exit(code ?? 0);
});
