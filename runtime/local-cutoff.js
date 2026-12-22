// A local answer that hit its length limit, carried a broken tool call, or held only thinking, did
// nothing. Instead of ending the task or starting over, the model is told what happened, gets the end
// of its own notes back and is asked for a smaller step, without another round of long thinking.
// Only several such answers in a row pause the task.
export const MAX_CUTOFFS=4;
const NOTES=12000;
const tail=text=>{const s=String(text||'').trim();return s.length>NOTES?'…'+s.slice(-NOTES):s;};
export function partialAnswer(message){
  const call=message?.tool_calls?.[0]?.function;
  return {notes:tail(message?.reasoning_content||message?.reasoning),text:tail(message?.content),
    ...(call?.name?{tool:String(call.name).slice(0,80),argumentChars:String(call.arguments||'').length}:{})};
}
export function cutoffNotice(partial={},kind='length'){
  const what=kind==='arguments'?'Your last tool call was not valid JSON, so it did not run.':
    kind==='empty'?'Your last answer held only thinking: no tool call and no text. Nothing has been done yet.':'Your last answer was cut off at the length limit. Nothing in it was run or saved.';
  const lines=['Nimbus: '+what];
  if(partial.tool)lines.push(`It was a ${partial.tool} call with ${partial.argumentChars} characters of arguments.`);
  lines.push('Take a smaller step now: one tool call, at most about 100 lines of text in it. Write a long file in parts: create it with the first part, then add the next part with another call.');
  if(kind!=='arguments')lines.push('Do not think it through again: work from your notes below. If the task needs no more tool calls, write the final answer.');
  if(partial.notes)lines.push('The end of your own notes from that answer:\n'+partial.notes);
  if(partial.text)lines.push('The end of the text you had written:\n'+partial.text);
  return lines.join('\n');
}
