// Puts everything a new PC needs for a restore beside the backups: the restore program, restic and instructions.
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODULES = ['restic.mjs', 'backup-sources.mjs', 'backup-inventory.mjs', 'backup-job.mjs', 'backup-restore.mjs'];
export const README = `Nimbus - restore on a new PC

1. Double-click Restore-Nimbus.cmd and allow it to make changes.
2. Type or paste the recovery key. It is not in this folder, and without it nothing here can be opened.
3. Type YES when the old PC is switched off. Two copies of Nimbus would disturb each other.

Then wait. The new PC needs the internet: Node, Python, Git, Claude, ChatGPT and the other programs
are downloaded from their makers, in the versions of the old PC. Nothing has to be installed first. At the end you see a check of every part;
the details are in C:\\Nimbus-Restore.log.

The new PC may ask once for the user name and password of the network drive. ChatGPT, Claude,
Google, Apple and other services can ask you to confirm the new device; that is their decision.

What only you can do afterwards:
- Paying by text: open chrome://extensions in Chrome, switch on developer mode, choose "Load unpacked" and
  take F:\\Nimbus\\data\\lumos\\connectors\\affirm-chrome. Then sign in to Affirm.
- Sign in again wherever a service asks for it.

If the model server (Jesse-server) is new too: start Restore-Server.ps1 on it, in PowerShell as administrator. It
brings back the models, the voice and their tasks, and names what is left to do.

An older backup:  Restore-Nimbus.cmd -Backup <name>    (names look like 20261222-031500)
`;
export async function writeRestoreKit({ target, root, modules = HERE }) {
  const kit = path.join(target, 'restore'), part = kit + '.new', old = kit + '.old';
  await fsp.rm(part, { recursive: true, force: true }); await fsp.mkdir(part, { recursive: true });
  for (const name of MODULES) await fsp.copyFile(path.join(modules, name), path.join(part, name));
  for (const name of ['Restore-Nimbus.cmd', 'Restore-Nimbus.ps1', 'Install-Programs.ps1', 'Restore-Server.ps1', 'finish.mjs']) await fsp.copyFile(path.join(root, 'restore', name), path.join(part, name));
  await fsp.copyFile(path.join(root, 'data', 'tools', 'restic', 'restic.exe'), path.join(part, 'restic.exe'));
  await fsp.writeFile(path.join(part, 'README.txt'), README.replaceAll('\n', '\r\n'));
  await fsp.rm(old, { recursive: true, force: true }); if (fs.existsSync(kit)) await fsp.rename(kit, old);
  await fsp.rename(part, kit); await fsp.rm(old, { recursive: true, force: true });
  return kit;
}
