import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const project = dirname(dirname(fileURLToPath(import.meta.url)));
const location = join(project, '.livex-runtime');
const local = existsSync(location) ? readFileSync(location, 'utf8').replace(/^\uFEFF/, '').trim() : null;
export const runtime = resolve(project, process.env.LIVEX_RUNTIME || local || '.runtime');
export const python = process.env.LIVEX_PYTHON || join(runtime, process.platform === 'win32' ? '.venv/Scripts/python.exe' : '.venv/bin/python');
