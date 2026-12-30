// A local answer that hit its length limit, carried a broken tool call, or held only thinking, did
// nothing. Instead of ending the task or starting over, the model is told what happened, gets the end
// of its own notes back and is asked for a smaller step, without another round of long thinking.
// Only several such answers in a row pause the task.
export const MAX_CUTOFFS=4;
// Pure thinking ends here and the model acts on it. Of 152 thoughts 95% stay under 2,100 tokens; the six over
// 4,000 went over the same plan again or ended in a plain read_file. Task 3176 had its fix in code after 1,400 of
// 7,800 tokens. A lower thinking effort does not help: "low" thought 10,700 tokens about the same step.
export const THINKING_TOKENS=4000;
// After a cut the model acts on the plan it has. Thinking stays on but short: Qwen4's template writes
// the thinking effort into the first line of the prompt, so switching it off made the server read
// everything again (task 3176: 33,700 tokens, over three minutes). Off is only the last resort.
export const afterCutoff=count=>!count?{think:true,thinkingTokens:THINKING_TOKENS}:count<3?{think:true,thinkingTokens:2000}:{think:false};
const NOTES=12000;
const tail=text=>{const s=String(text||'').trim();return s.length>NOTES?'…'+s.slice(-NOTES):s;};
export function partialAnswer(message){
  const call=message?.tool_calls?.[0]?.function;
  const thinking=String(message?.reasoning_content||message?.reasoning||'').trim();
  return {notes:tail(thinking),thinking,text:tail(message?.content),
    ...(call?.name?{tool:String(call.name).slice(0,80),argumentChars:String(call.arguments||'').length}:{})};
}
const CUT_THOUGHT='(This answer ended before anything was done.)',SMALLER='Take a smaller step now: one tool call, ';
export const isCutThought=message=>message?.role==='assistant'&&message.content===CUT_THOUGHT;
export const isCutoffNotice=message=>message?.role==='user'&&typeof message.content==='string'&&message.content.startsWith('Nimbus: ')&&message.content.includes('\n'+SMALLER);
// The whole thinking goes back as the model's own message, so nothing of the plan is lost.
export function cutoffMessages(partial={},kind='length'){
  if(kind==='arguments'||!partial.thinking)return[{role:'user',content:cutoffNotice(partial,kind)}];
  return[{role:'assistant',content:CUT_THOUGHT,reasoning_content:partial.thinking},{role:'user',content:cutoffNotice({...partial,notes:''},kind)+'\nAll of your thinking so far is in your previous message.'}];
}
export function cutoffNotice(partial={},kind='length'){
  const what=kind==='thinking'?'You have planned long enough, so this thought was ended. Nothing has been run or saved yet.':kind==='arguments'?'Your last tool call was not valid JSON, so it did not run.':
    kind==='empty'?'Your last answer held only thinking: no tool call and no text. Nothing has been done yet.':'Your last answer was cut off at the length limit. Nothing in it was run or saved.';
  const lines=['Nimbus: '+what];
  if(partial.tool)lines.push(`It was a ${partial.tool} call with ${partial.argumentChars} characters of arguments.`);
  lines.push(SMALLER+'at most about 100 lines of text in it. Write a long file in parts: create it with the first part, then add the next part with another call.');
  if(kind!=='arguments')lines.push('If the task has several parts, do only the first one now and finish it completely (test, change, check) before you plan the next.');
  if(kind!=='arguments')lines.push('Do not think it through again: work from your notes. If the task needs no more tool calls, write the final answer.');
  if(partial.notes)lines.push('The end of your own notes from that answer:\n'+partial.notes);
  if(partial.text)lines.push('The end of the text you had written:\n'+partial.text);
  return lines.join('\n');
}
