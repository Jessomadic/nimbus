// Files attached to chat messages. Each lives in data/uploads/<id>/ with the original file and meta.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DATA_DIR} from '../db.js';

const UPLOADS = path.join(DATA_DIR, 'uploads');
const safeName = n => String(n || 'file').replace(/[\/\\\0]/g, '_').replace(/^\.+/, '_').slice(0, 120) || 'file';
export const uploadPath = f => path.join(UPLOADS, f.id, f.name);
export function readUpload(id) {
  if (!/^[a-f0-9]{24}$/.test(String(id))) return null;
  try { return JSON.parse(fs.readFileSync(path.join(UPLOADS, id, 'meta.json'), 'utf8')); } catch { return null; }
}
export function saveUpload(name, type, data) {
  const f = {id: crypto.randomBytes(12).toString('hex'), name: safeName(name), type: String(type || '').slice(0, 100), size: data.length};
  fs.mkdirSync(path.join(UPLOADS, f.id), {recursive: true});
  fs.writeFileSync(uploadPath(f), data);
  fs.writeFileSync(path.join(UPLOADS, f.id, 'meta.json'), JSON.stringify(f));
  return f;
}
