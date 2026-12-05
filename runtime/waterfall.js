// Availability and failure reporting for an agent's model waterfall. A run starts at the
// first available entry of effectiveWaterfall() and moves down on a provider failure.
// Availability checks are cheap and never make a paid call: they read the cached
// Codex/Claude account status, the limit memos and the local health probe.
import {config} from './config.js';
import * as codexModule from './codex.js';
import {claudeStatus,claudeBlock,claudeModelAvailable,resolveClaudeModel} from './claude.js';
import * as localModule from './local.js';
import {openaiCatalogTiers} from './plan-models.js';
import {isClaudeTier,backendOf,tierLabel,effectiveWaterfall,customWaterfall} from './provider-catalog.js';
import {formatReset} from './provider-limits.js';

// Paid usage (Claude extra usage, purchased Codex credits) needs the global switch or the agent's own.
export const paidAllowed=(bot,c=config())=>c.billing?.allowPaidUsage===true||Number(bot?.allow_paid_usage)===1;

export async function providerSnapshot(c=config()){
  const [openai,claude]=await Promise.all([codexModule.cloudStatus(),claudeStatus()]);
  return {c,openai,claude,openaiTiers:new Set(openaiCatalogTiers(openai,c))};
}

// Codex account/rateLimits/read: a spent window means Codex either stops or, when the
// account holds purchased credits, keeps going on those credits. Returns why Codex
// must not be used, or null.
export function codexWindowBlock(limits,{allowPaid=false,now=Date.now()}={}){
  const r=limits?.rateLimits;
  const exhausted=[r?.primary,r?.secondary].filter(w=>w&&w.usedPercent>=100);
  const reached=limits?.ordinaryUsageAllowed===false||r?.spendControlReached||r?.rateLimitReachedType||exhausted.length>0;
  if(!reached)return null;
  const credits=r?.credits,wouldSpend=!!(credits&&(credits.hasCredits||credits.unlimited));
  if(wouldSpend&&allowPaid)return null;
  const resets=Math.max(0,...exhausted.map(w=>Number(w.resetsAt)||0))*1000;
  const what=/credits_depleted/.test(String(r?.rateLimitReachedType))?'credits depleted':'usage limit reached';
  return {until:resets>now?resets:null,reason:`${what}${resets>now?` (resets ${formatReset(resets,now)})`:''}${wouldSpend?' — purchased credits not used':''}`};
}

const stripLabel=text=>String(text||'').replace(/^(Unsloth|Local|Claude(?: \w+)?|OpenAI(?: Codex)?|GPT \w+)\s*:\s*/i,'');

// {available, reason} for one waterfall entry. `reason` is the true cause when unavailable.
export async function tierAvailability(tier,snap,{allowPaid=false}={}){
  const {c}=snap,no=reason=>({available:false,reason});
  if(tier==='local'){
    if(typeof localModule.localAvailability==='function'){
      let result;try{result=await localModule.localAvailability(c);}catch(error){return no(stripLabel(error.message));}
      return result?.available?{available:true,reason:''}:no(stripLabel(result?.reason)||'not available');
    }
    return c.local.enabled===false?no('disabled in settings'):{available:true,reason:''};
  }
  if(isClaudeTier(tier)){
    const a=snap.claude||{};
    if(!c.claude?.enabled)return no('disabled in settings');
    const paidOnly=a.limited&&a.limitedPaidOnly&&allowPaid;
    if(!a.ok&&!paidOnly){
      if(a.limited)return no(a.limitReason||`usage limit reached (resets ${formatReset(a.limitedUntil)})`);
      return no(a.error||(a.subscription===false?'not signed in — connect Claude from the user menu':'not connected'));
    }
    const block=claudeBlock({allowPaid});if(block)return no(block.reason);
    if(!(a.allowedTiers||[]).includes(tier))return no(`${tierLabel(tier)} is not included in the connected ${a.plan||'Claude'} plan`);
    if(!claudeModelAvailable(resolveClaudeModel(tier,c)))return no('the subscription refused this model (it needs paid usage credits or a higher plan)');
    return {available:true,reason:''};
  }
  const s=snap.openai||{};
  if(!c.cloud.enabled)return no('disabled in settings');
  if(s.error)return no(`unable to contact (${String(s.error).replace(/\s+/g,' ').slice(0,160)})`);
  if(!s.subscription)return no('not signed in with a ChatGPT subscription (run codex login)');
  const memo=codexModule.codexLimited?.();
  if(memo)return no(memo.reason||`usage limit reached (resets ${formatReset(memo.until)})`);
  const window=codexWindowBlock(s.limits,{allowPaid});if(window)return no(window.reason);
  if(!snap.openaiTiers.has(tier))return no(`${tierLabel(tier)} is not included in the connected ChatGPT plan`);
  return {available:true,reason:''};
}

// For GET /api/bots/:id/waterfall and /waterfall.
export async function waterfallStatus(bot,{c=config(),snap}={}){
  snap??=await providerSnapshot(c);
  const effective=effectiveWaterfall(bot,c),allowPaid=paidAllowed(bot,c),status=[];
  for(const tier of effective)status.push({tier,label:tierLabel(tier),...await tierAvailability(tier,snap,{allowPaid})});
  return {custom:customWaterfall(bot),effective,status,allowPaid};
}

// The provider's own reason for an error, without the "Claude:" style prefix.
export function failureReason(error){
  if(error?.reason)return String(error.reason);
  const text=String(error?.message||error||'failed').replace(/\s+/g,' ').trim();
  return stripLabel(text.replace(/^Claude Code:\s*/i,'')).slice(0,300);
}
export const sourceNotice=(tier,reason,next)=>`${tierLabel(tier)}: ${reason}${next?` — trying ${tierLabel(next)}`:''}`;
export function exhaustedMessage(failures){
  return `No source in this agent's waterfall could run the task:\n${failures.map(f=>`• ${tierLabel(f.tier)}: ${f.reason}`).join('\n')}`;
}
// Backends whose failure also rules out the rest of their tiers within the same run.
export const SOURCE_WIDE_CODES=new Set(['claude_limit','claude_auth','codex_limit','codex_unreachable']);
export {backendOf};
