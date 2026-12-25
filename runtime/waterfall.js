// Availability and failure reporting for an agent's model waterfall. A run starts at the
// first available entry of effectiveWaterfall() and moves down on a provider failure.
// Availability checks are cheap and never make a paid call: they read the cached
// Codex/Claude account status, the limit memos and the local health probe.
import {config} from './config.js';
import * as codexModule from './codex.js';
import {claudeStatus,claudeBlock,claudeModelAvailable,resolveClaudeModel} from './claude.js';
import * as localModule from './local.js';
import {openaiCatalogTiers} from './plan-models.js';
import {isClaudeTier,backendOf,tierLabel,effectiveWaterfall,customWaterfall,tierOfModel} from './provider-catalog.js';
import {formatReset,codexWindowBlock} from './provider-limits.js';
import {agentSettings} from './delegation-rules.js';
export {codexWindowBlock};

// Paid usage (Claude extra usage, purchased Codex credits) needs the global switch or the agent's own.
export const paidAllowed=(bot,c=config())=>c.billing?.allowPaidUsage===true||Number(bot?.allow_paid_usage)===1;

export async function providerSnapshot(c=config()){
  const [openai,claude]=await Promise.all([codexModule.cloudStatus(),claudeStatus()]);
  return {c,openai,claude,openaiTiers:new Set(openaiCatalogTiers(openai,c))};
}
// A fallback or a new turn must not reuse the run-start Codex status: its usage windows may have been spent since.
export async function refreshOpenai(snap){
  snap.openai=await codexModule.cloudStatus({fresh:true});
  snap.openaiTiers=new Set(openaiCatalogTiers(snap.openai,snap.c));
  return snap;
}

// Why a source is switched off by settings or the connected plan (as opposed to failing right now), or ''.
// Such sources stay out of the default waterfall so no run posts a "disabled" note for them.
export function settingsDisabledReason(tier,snap){
  const {c}=snap;
  if(tier==='local')return c.local?.enabled===false?'disabled in settings':'';
  if(isClaudeTier(tier)){
    if(!c.claude?.enabled)return 'disabled in settings';
    const a=snap.claude||{};
    return a.subscription&&a.allowedTiers?.length&&!a.allowedTiers.includes(tier)?`${tierLabel(tier)} is not included in the connected ${a.plan||'Claude'} plan`:'';
  }
  if(!c.cloud?.enabled)return 'disabled in settings';
  const s=snap.openai||{};
  return s.subscription&&!s.error&&snap.openaiTiers.size&&!snap.openaiTiers.has(tier)?`${tierLabel(tier)} is not included in the connected ChatGPT plan`:'';
}
// {all, effective}: the agent's full order, and the order a run walks. A custom list is the
// owner's explicit choice and is kept whole; the default order drops sources settings disable,
// except a pinned or per-run model, which is never silently skipped.
export function runWaterfall(bot,snap,{override=''}={}){
  const all=effectiveWaterfall(bot,snap.c,{override});
  if(customWaterfall(bot))return {all,effective:all};
  const explicit=new Set([tierOfModel(override,snap.c),tierOfModel(bot?.model||bot?.runtime,snap.c)].filter(Boolean));
  const kept=all.filter(tier=>explicit.has(tier)||!settingsDisabledReason(tier,snap));
  return {all,effective:kept.length?kept:all};
}

const stripLabel=text=>String(text||'').replace(/^(Unsloth|Local|Claude(?: \w+)?|OpenAI(?: Codex)?|GPT \w+)\s*:\s*/i,'');

// {available, reason} for one waterfall entry. `reason` is the true cause when unavailable.
export async function tierAvailability(tier,snap,{allowPaid=false}={}){
  const {c}=snap,no=reason=>({available:false,reason});
  if(tier==='local'){
    // The settings switch is checked first so the reason is the same with or without Unsloth's own probe.
    if(c.local.enabled===false)return no('disabled in settings');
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
  // Without a usage read Nimbus cannot tell whether Codex would draw purchased credits.
  if(!allowPaid&&!s.limits)return no(`usage status unavailable (${String(s.limitsError||'no rate-limit data').replace(/\s+/g,' ').slice(0,160)})`);
  const window=codexWindowBlock(s.limits,{allowPaid});if(window)return no(window.reason);
  if(!snap.openaiTiers.has(tier))return no(`${tierLabel(tier)} is not included in the connected ChatGPT plan`);
  return {available:true,reason:''};
}

// For GET /api/bots/:id/waterfall and /waterfall.
// `effective` is the order a run walks; `status` also lists the sources the default order leaves out.
export async function waterfallStatus(bot,{c=config(),snap}={}){
  c=agentSettings(bot?.id,c);snap??=await providerSnapshot(c);
  const {all,effective}=runWaterfall(bot,snap),allowPaid=paidAllowed(bot,c),status=[];
  for(const tier of all)status.push({tier,label:tierLabel(tier),...await tierAvailability(tier,snap,{allowPaid})});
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
// Pause before the single retry of a per-minute API throttle (mutable so tests can shorten it).
export const transientBackoff={ms:3000};
export const SOURCE_WIDE_CODES=new Set(['claude_limit','claude_auth','codex_limit','codex_unreachable','codex_usage_unknown']);
export {backendOf};
