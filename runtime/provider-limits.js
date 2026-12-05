// Provider failure vocabulary shared by the Claude, Codex and waterfall code: reset
// times parsed from provider text, true-reason classification, and the environment
// Codex is allowed to inherit. Pure functions; nothing here calls a provider.

const MONTHS=['jan','feb','mar','apr','may','jun','jul','aug','sep','oct','nov','dec'];
const clean=text=>String(text??'').replace(/ /g,' ');

// "2:10 AM" within a day of now, otherwise "Dec 21, 9:02 PM" (local time zone).
export function formatReset(ms,now=Date.now()){
  if(!Number.isFinite(ms))return '';
  const d=new Date(ms),time=clean(d.toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'}));
  if(ms-now<20*3600000)return time;
  return `${d.toLocaleDateString('en-US',{month:'short',day:'numeric'})}, ${time}`;
}

function zoneOffset(ms,zone){
  const parts=Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(new Date(ms)).map(p=>[p.type,p.value]));
  return Date.UTC(+parts.year,+parts.month-1,+parts.day,+parts.hour,+parts.minute,+parts.second)-Math.floor(ms/1000)*1000;
}
// Epoch ms of a wall-clock time in an IANA zone, or in the host zone when none is given.
function wallClock(year,month,day,hour,minute,zone){
  if(!zone)return new Date(year,month,day,hour,minute).getTime();
  const guess=Date.UTC(year,month,day,hour,minute);
  let ms=guess-zoneOffset(guess,zone);ms=guess-zoneOffset(ms,zone);return ms;
}
const to24=(hour,meridiem)=>{hour=Number(hour)%12;return /^p/i.test(meridiem)?hour+12:hour;};

// Reset time named in provider text, as epoch ms, or null.
//   "try again at Dec 21st, 2026 9:02 PM"   "resets 2:10am (America/New_York)"   "Resets at 5pm."
export function parseResetTime(text,now=Date.now()){
  text=clean(text);
  const dated=/([A-Za-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?(\d{1,2}):(\d{2})\s*([AaPp][Mm])/.exec(text);
  if(dated){
    const month=MONTHS.indexOf(dated[1].slice(0,3).toLowerCase());
    if(month>=0){
      const year=dated[3]?Number(dated[3]):new Date(now).getFullYear();
      let ms=wallClock(year,month,Number(dated[2]),to24(dated[4],dated[6]),Number(dated[5]));
      if(!dated[3]&&ms<now)ms=wallClock(year+1,month,Number(dated[2]),to24(dated[4],dated[6]),Number(dated[5]));
      return ms;
    }
  }
  const timed=/\bresets?(?:\s+at)?\s+(\d{1,2})(?::(\d{2}))?\s*([AaPp][Mm])(?:\s*\(([A-Za-z_]+(?:\/[A-Za-z_+-]+)+)\))?/i.exec(text);
  if(timed){
    const hour=to24(timed[1],timed[3]),minute=Number(timed[2]||0);let zone=timed[4];
    if(zone){try{new Intl.DateTimeFormat('en-US',{timeZone:zone});}catch{zone=undefined;}}
    const local=ms=>zone?Object.fromEntries(new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric'}).formatToParts(new Date(ms)).map(p=>[p.type,+p.value])):{year:new Date(ms).getFullYear(),month:new Date(ms).getMonth()+1,day:new Date(ms).getDate()};
    for(let add=0;add<3;add++){
      const day=local(now+add*86400000),ms=wallClock(day.year,day.month-1,day.day,hour,minute,zone);
      if(ms>now)return ms;
    }
  }
  return null;
}

const MODEL_UNAVAILABLE=/requires usage credits|not available (on|for) your plan|model.*not (found|available)|invalid model/i;
const CLAUDE_LIMIT=/monthly spend limit|out of usage credits|usage limit|limit reached|hit your|reached your|rate.?limit|\bresets?\b/i;
// True reason for a Claude Code error result. Returns null when the text is neither.
export function classifyClaudeError(text,now=Date.now()){
  text=clean(text);
  if(CLAUDE_LIMIT.test(text)){
    const resetAt=parseResetTime(text,now);
    const what=/monthly spend limit/i.test(text)?'monthly spend limit reached':/out of usage credits/i.test(text)?'out of usage credits':'usage limit reached';
    const reason=`${what}${resetAt?` (resets ${formatReset(resetAt,now)})`:''}`;
    return {code:'claude_limit',reason,resetAt};
  }
  if(MODEL_UNAVAILABLE.test(text))return {code:'claude_model_unavailable',reason:text.slice(0,200),resetAt:null};
  return null;
}

const CODEX_LIMIT=/usage limit|rate.?limit|\b429\b|too many requests|quota|credits? (?:are )?(?:depleted|exhausted)|out of credits/i;
const CODEX_UNREACHABLE=/ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENOENT|EACCES|EPERM|No working Codex CLI|getaddrinfo|timed out|app-server exited|disconnected|spawn|unable to connect|could not connect|network|socket|\b50[234]\b/i;
// True reason for a Codex failure message. Returns null when the text is neither.
export function classifyCodexError(text,now=Date.now()){
  text=clean(text);
  if(CODEX_LIMIT.test(text)){
    const resetAt=parseResetTime(text,now);
    return {code:'codex_limit',reason:`usage limit reached${resetAt?` (resets ${formatReset(resetAt,now)})`:''}`,resetAt};
  }
  if(CODEX_UNREACHABLE.test(text)){
    const detail=text.replace(/\s+/g,' ').trim().slice(0,160);
    return {code:'codex_unreachable',reason:`unable to contact (${detail})`,resetAt:null};
  }
  return null;
}

// Codex runs on the ChatGPT subscription only. Nothing that selects an API key, a
// proxy or another organisation's billing is inherited by the app-server.
const CODEX_STRIPPED=/^(OPENAI_API_KEY|CODEX_API_KEY|OPENAI_BASE_URL|OPENAI_ORG\w*|OPENAI_PROJECT\w*)$/i;
export function codexChildEnv(env=process.env){
  const out={};
  for(const [key,value] of Object.entries(env))if(!CODEX_STRIPPED.test(key))out[key]=value;
  return out;
}
