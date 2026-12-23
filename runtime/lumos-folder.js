import path from 'node:path';
import { config } from './config.js';
import { DATA_DIR } from './data-dir.js';
// The folder with everything Lumos needs beside Nimbus itself: knowledge base, connectors, iMessage bridge.
// One setting (backup.lumosFolder) names it for the whole program; without it, it lies in the data folder.
export const lumosFolder = (...parts) => path.join(config().backup.lumosFolder || path.join(DATA_DIR, 'hermes'), ...parts);
