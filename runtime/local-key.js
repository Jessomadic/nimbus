import fs from 'node:fs';
import path from 'node:path';
import { config, saveConfig } from './config.js';
import { DATA_DIR } from './data-dir.js';
import { localToken, protectToFile, forgetProtected } from './credentials.js';

// Unsloth Studio API key, stored DPAPI-encrypted (raw bytes) so `localToken` reads it unchanged.
// The key is never returned, logged or echoed in an error.
export const KEY_PATTERN = /^sk-unsloth-[A-Za-z0-9]{16,}$/;
export const keyFile = () => path.join(DATA_DIR, 'credentials', 'unsloth.token');
const same = (a, b) => !!a && !!b && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

async function verify(key) {
  const base = String(config().local.baseUrl).replace(/\/+$/, '');
  try {
    const response = await fetch(base + '/models', { redirect: 'error', headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(3000) });
    await response.body?.cancel();
    if (response.ok) return { valid: true, message: 'Unsloth accepted this key.' };
    if (response.status === 401 || response.status === 403) return { valid: false, message: 'Unsloth rejected this key' };
    return { valid: null, message: `Saved. Unsloth answered ${response.status}, so the key couldn't be checked yet.` };
  } catch {
    return { valid: null, message: "Saved. Unsloth isn't running, so the key couldn't be checked yet." };
  }
}

export async function localKeyStatus() {
  const local = config().local, checkedAt = new Date().toISOString();
  const file = local.tokenDpapiFile && fs.existsSync(local.tokenDpapiFile) ? local.tokenDpapiFile : '';
  const source = file ? 'file' : (process.env[local.tokenEnv] ? 'env' : 'none');
  if (source === 'none') return { configured: false, source, valid: null, checkedAt, message: 'No Unsloth API key is set.' };
  let key;
  try { key = await localToken({ ...local, tokenDpapiFile: file }); }
  catch { return { configured: true, source, valid: false, checkedAt, message: "The saved key couldn't be read. Save it again." }; }
  return { configured: true, source, checkedAt, ...await verify(key) };
}

export async function saveLocalKey(input) {
  const key = typeof input === 'string' ? input.trim() : '';
  if (!KEY_PATTERN.test(key)) { const error = new Error('That does not look like an Unsloth API key. It starts with sk-unsloth- followed by at least 16 letters or digits.'); error.statusCode = 400; throw error; }
  const file = keyFile();
  await protectToFile(key, file);
  if (!same(config().local.tokenDpapiFile, file)) saveConfig({ local: { tokenDpapiFile: file.replaceAll('\\', '/') } });
  return { configured: true, source: 'file', checkedAt: new Date().toISOString(), ...await verify(key) };
}

export async function removeLocalKey() {
  const file = keyFile();
  fs.rmSync(file, { force: true });
  forgetProtected(file);
  // A config pointing at a missing file would make every Unsloth call fail on the read itself.
  if (same(config().local.tokenDpapiFile, file)) saveConfig({ local: { tokenDpapiFile: '' } });
  return localKeyStatus();
}
