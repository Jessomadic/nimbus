// One short, tool-free Claude answer through the Claude Code subscription login,
// for small host decisions such as Lumos topic routing. No Nimbus tools, no
// built-in tools, no session history. The stream is watched like a worker turn: when
// Claude Code moves into paid extra usage and billing.allowPaidUsage is off, the
// process is killed and the call fails with claude_limit.
import {launch} from './process.js';
import {claudeBin,claudeEnv,resolveClaudeModel,claudeBlock,markClaudeLimited,markClaudeModelUnavailable,noteClaudeRateLimit,rateLimitVerdict,DEFAULT_LIMIT_MS} from './claude.js';
import {classifyClaudeError} from './provider-limits.js';
import {config} from './config.js';

export async function claudeQuick({system,prompt,tier='claude-haiku',timeoutMs=12000,c=config(),spawnProcess=launch}){
  const allowPaid=c.billing?.allowPaidUsage===true;
  const blocked=claudeBlock({allowPaid});
  if(blocked)throw Object.assign(new Error('Claude: '+blocked.reason),{code:'claude_limit'});
  const model=resolveClaudeModel(tier,c);
  const args=['-p','--output-format','stream-json','--verbose','--model',model,'--effort','low','--tools','',
    '--strict-mcp-config','--mcp-config','{"mcpServers":{}}','--disable-slash-commands','--no-session-persistence',
    '--setting-sources','','--system-prompt',system];
  const child=spawnProcess(claudeBin(c.claude?.bin),args,{env:await claudeEnv(),stdio:['pipe','pipe','pipe']});
  let buffer='',err='',result=null,fatal=null;
  const kill=()=>{try{child.kill();}catch{}};
  const onLine=line=>{
    let msg;try{msg=JSON.parse(line);}catch{return;}
    if(msg.type==='system'&&msg.subtype==='init'&&msg.apiKeySource&&!['none','oauth'].includes(msg.apiKeySource)){fatal??=new Error('Claude quick answer used an API key; subscription only');kill();}
    else if(msg.type==='rate_limit_event'){
      noteClaudeRateLimit(msg.rate_limit_info);
      const verdict=rateLimitVerdict(msg.rate_limit_info,{allowPaid});
      if(verdict){markClaudeLimited(verdict.until-Date.now(),{reason:verdict.reason,paidOnly:verdict.paid});fatal??=Object.assign(new Error('Claude: '+verdict.reason),{code:'claude_limit',reason:verdict.reason,resetAt:verdict.until});kill();}
    }else if(msg.type==='result')result=msg;
  };
  child.stdout.on('data',d=>{buffer+=d;let at;while((at=buffer.indexOf('\n'))>=0){const line=buffer.slice(0,at);buffer=buffer.slice(at+1);if(line.trim())onLine(line);}});
  child.stderr.on('data',d=>{err=(err+d).slice(-2000);});
  child.stdin.on('error',()=>{});child.stdin.end(prompt);
  const timer=setTimeout(kill,timeoutMs);
  const code=await new Promise(resolve=>{child.on('error',()=>resolve(-1));child.on('close',resolve);});
  clearTimeout(timer);
  if(buffer.trim())onLine(buffer);
  if(fatal)throw fatal;
  if(!result)throw new Error(`Claude quick answer failed (${code}): ${err.slice(-300)}`);
  if(result.is_error){
    const text=String(result.result||result.subtype),known=classifyClaudeError(text);
    if(known?.code==='claude_limit'){markClaudeLimited(known.resetAt&&known.resetAt>Date.now()?known.resetAt-Date.now():DEFAULT_LIMIT_MS,{reason:known.reason});throw Object.assign(new Error('Claude: '+known.reason),{code:'claude_limit',reason:known.reason});}
    if(known?.code==='claude_model_unavailable'){markClaudeModelUnavailable(model);throw Object.assign(new Error(`Claude model ${model} is not available on this subscription: ${text}`),{code:known.code});}
    if(known)throw Object.assign(new Error('Claude: '+known.reason),{code:known.code,reason:known.reason});
    throw new Error('Claude quick answer: '+text);
  }
  return String(result.result||'');
}
