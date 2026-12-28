// Lumos Display, step 17: the voice settings and their check.
// The voice server is the local speech service; the two files are relative paths
// inside the project, never absolute and never with "..".
import path from 'node:path';

export const VOICE_DEFAULTS = {
  enabled: false,
  port: 8798,
  speechUrl: 'http://127.0.0.1:17494',
  speechKeyFile: 'credentials/speech-jesse-server.token',
  connectScript: 'host-tools/speech/Connect-Speech.ps1',
  quickOrder: [],
  rights: 'all',
  // Step 45: the program that runs the large model for the word "Lumos", and the model.
  wakePython: '',
  wakeModel: 'voice/wake/lumos.onnx',
  // Where the screen stands, {latitude, longitude}: the real sky and weather there. null: no sky. It only goes, rounded, to the US National Weather Service.
  place: null,
};

// The models a quick order may name, in the order they are offered.
const MODELS = ['sol', 'terra', 'luna', 'astra', 'claude-haiku', 'claude-sonnet', 'claude-opus', 'local'];

// A text that is not empty, relative, and without "..".
function relFile(value, field) {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`voice.${field} must be a non-empty text`);
  if (path.isAbsolute(value) || /^[a-zA-Z]:/.test(value) || value.split(/[\\/]/).includes('..')) {
    throw new Error(`voice.${field} must be relative and without ".."`);
  }
}

export function validateVoice(v) {
  if (typeof v?.enabled !== 'boolean') throw new Error('voice.enabled must be true or false');
  if (!Number.isInteger(v.port) || v.port < 1024 || v.port > 65535) {
    throw new Error('voice.port must be a whole number from 1024 to 65535');
  }
  let url;
  try { url = new URL(v.speechUrl); } catch { throw new Error('voice.speechUrl must be an http address on 127.0.0.1 or localhost'); }
  if (url.protocol !== 'http:' || (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')) {
    throw new Error('voice.speechUrl must be an http address on 127.0.0.1 or localhost');
  }
  relFile(v.speechKeyFile, 'speechKeyFile');
  relFile(v.connectScript, 'connectScript');
  if (!Array.isArray(v.quickOrder) || v.quickOrder.length > 5 || v.quickOrder.some(m => !MODELS.includes(m))) {
    throw new Error('voice.quickOrder must be a list of at most 5 known models');
  }
  if (v.rights !== 'all' && v.rights !== 'answers') throw new Error('voice.rights must be all or answers');
  // Step 45: wakePython may be empty (then no word check); wakeModel is a relative file.
  if (v.wakePython !== undefined && typeof v.wakePython !== 'string') throw new Error('voice.wakePython must be a text');
  if (v.wakeModel !== undefined) relFile(v.wakeModel, 'wakeModel');
  if (v.place !== undefined && v.place !== null) {
    const {latitude, longitude} = typeof v.place === 'object' ? v.place : {};
    if (!Number.isFinite(latitude) || Math.abs(latitude) > 90 || !Number.isFinite(longitude) || Math.abs(longitude) > 180) throw new Error('voice.place must be null or have a latitude and a longitude');
  }
  return v;
}
