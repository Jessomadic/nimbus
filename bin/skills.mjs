import fs from 'node:fs';
import {discoverSkills,importSkills,inspectSkillImport,retireSkillPackage} from '../runtime/skills.js';
const [mode,source,destination,previous]=process.argv.slice(2);
if(!source||!['inspect','verify','import','update','retire'].includes(mode)||(['update','retire'].includes(mode)&&!previous))throw new Error('Usage: inspect ROOT | verify IMPORT | import SOURCE NEW_DEST | update SOURCE NEW_DEST PREVIOUS_IMPORT | retire IMPORT PACKAGE NOTE');
const result=mode==='inspect'?discoverSkills([source]):mode==='verify'?inspectSkillImport(source):mode==='retire'?retireSkillPackage(source,destination,previous):importSkills(source,destination,{previous:mode==='update'?previous:undefined});
process.stdout.write(JSON.stringify(result,null,2)+'\n');
if((mode==='verify'||mode==='retire')&&!result.valid)process.exitCode=1;
