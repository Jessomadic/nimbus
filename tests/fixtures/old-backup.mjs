// Writes a small backup of the former .nbak kind, so that reading old ones stays tested.
import fs from 'node:fs';
import path from 'node:path';
import {createCipheriv,randomBytes} from 'node:crypto';
import {pipeline} from 'node:stream/promises';
import {DatabaseSync} from 'node:sqlite';
import {ZipArchive} from 'archiver';
export async function writeOldBackup({dataDir,key,file}){
  const copy=file+'.db',db=new DatabaseSync(path.join(dataDir,'nimbus.db'));db.exec('PRAGMA busy_timeout=5000');db.exec("VACUUM INTO '"+copy.replaceAll("'","''")+"'");db.close();
  const archive=new ZipArchive({zlib:{level:6}}),iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);fs.writeFileSync(file,Buffer.concat([Buffer.from('NIMBUS02'),iv]));
  const written=pipeline(archive,cipher,fs.createWriteStream(file,{flags:'a'}));
  archive.file(copy,{name:'data/nimbus.db'});archive.file(path.join(dataDir,'artifact.txt'),{name:'data/artifact.txt'});
  archive.append('{"connectors":{},"browser":{},"localToken":null}',{name:'portable-credentials.json'});archive.append('{"format":2}',{name:'manifest.json'});
  await archive.finalize();await written;fs.appendFileSync(file,cipher.getAuthTag());fs.rmSync(copy);return{file};
}
