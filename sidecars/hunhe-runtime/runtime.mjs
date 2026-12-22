/**
 * Antigravity Sidecar daemon for 魂核 (SoulCore) 0.2.23 — Open-Source Edition.
 *
 * Configures an isolated persistent data dir (`~/.gemini/hunhe-0.2.23-data`),
 * optionally loads user-local path overrides from `<SOUL_DATA_DIR>/sidecar-env.json`
 * (never committed to git), and starts `runtime/server.mjs` in-process so it
 * inherits all Antigravity sidecar env vars (`ANTIGRAVITY_LS_ADDRESS`,
 * `ANTIGRAVITY_CSRF_TOKEN`, `ANTIGRAVITY_AGENTAPI_EXE`).
 */
import { existsSync, readFileSync } from 'node:fs';
import {pluginData,pluginPort} from '../../runtime/plugin-port.mjs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_ROOT = resolve(__dirname, '../..');

if (!process.env.SOUL_DATA_DIR) {
  process.env.SOUL_DATA_DIR = pluginData;
}
if (!process.env.SOUL_PROFILE) {
  process.env.SOUL_PROFILE = 'fresh';
}
process.env.SOUL_PORT = String(pluginPort());
if (!process.env.SOUL_AUTO_CONNECT) {
  process.env.SOUL_AUTO_CONNECT = '1';
}

// Optional user-local overrides file: ~/.gemini/hunhe-0.2.23-data/sidecar-env.json
// Allowed keys: SOUL_NERONET_DIR, SOUL_SNOWLUMA_DIR, SOUL_GROUP_INDEX, SOUL_TTS_FILE, SOUL_PORT, SOUL_AUTO_CONNECT
const ALLOWED_ENV_KEYS = new Set([
  'SOUL_NERONET_DIR',
  'SOUL_SNOWLUMA_DIR',
  'SOUL_GROUP_INDEX',
  'SOUL_TTS_FILE',
  'SOUL_PORT',
  'SOUL_AUTO_CONNECT',
  'SOUL_ASR_PYTHON',
  'SOUL_ASR_MODEL',
]);
const envFile = join(process.env.SOUL_DATA_DIR, 'sidecar-env.json');
if (existsSync(envFile)) {
  try {
    const overrides = JSON.parse(readFileSync(envFile, 'utf8'));
    if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      for (const [k, v] of Object.entries(overrides)) {
        if (ALLOWED_ENV_KEYS.has(k) && !process.env[k] && typeof v === 'string' && v.trim()) {
          process.env[k] = v.trim();
        }
      }
    }
  } catch (err) {
    console.warn('[hunhe-runtime] failed to parse sidecar-env.json:', err?.message ?? err);
  }
}

// Auto-wire NeroNet group recovery SQLite when SOUL_NERONET_DIR is configured
if (!process.env.SOUL_GROUP_INDEX && process.env.SOUL_NERONET_DIR) {
  const idx = join(process.env.SOUL_NERONET_DIR, 'data', 'data', 'upper', 'messages.sqlite');
  if (existsSync(idx)) process.env.SOUL_GROUP_INDEX = idx;
}

// Auto-wire Doubao direct TTS credentials file inside the user's private data directory if present
if (!process.env.SOUL_TTS_FILE) {
  const defaultTts = join(process.env.SOUL_DATA_DIR, 'doubao-tts.txt');
  if (existsSync(defaultTts)) process.env.SOUL_TTS_FILE = defaultTts;
}

process.env.PLUGIN_ROOT = PLUGIN_ROOT;

console.log('[hunhe-runtime] starting SoulCore 0.2.23 sidecar', {
  dataDir: process.env.SOUL_DATA_DIR,
  port: process.env.SOUL_PORT,
  onebotAutoDiscovery: Boolean(process.env.SOUL_NERONET_DIR || process.env.SOUL_SNOWLUMA_DIR),
  groupIndex: Boolean(process.env.SOUL_GROUP_INDEX),
  ttsFile: Boolean(process.env.SOUL_TTS_FILE),
  agLs: Boolean(process.env.ANTIGRAVITY_LS_ADDRESS && process.env.ANTIGRAVITY_CSRF_TOKEN),
});

await import('../../runtime/server.mjs');
