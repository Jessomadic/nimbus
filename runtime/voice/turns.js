// Lumos Display, step 18: one turn for each quick model.
// createTurns({getConfig, cwd, codexTurn, claudeTurn, nodeChat, cloudModel, claudeModel, warm})
// returns a function per model (sol, terra, luna, astra, claude-haiku, claude-sonnet,
// claude-opus, local). Each takes {instructions, messages, tools, callTool, signal, live}
// and is a promise for the text. Paid use is never allowed here, whatever the settings say.
export function createTurns({getConfig, cwd, codexTurn, claudeTurn, nodeChat, cloudModel, claudeModel, warm = null}) {
  let steps = {};
  // The codex family: sol, terra, luna, astra. After the turn is over (also after
  // an error) the warm client is prepared again, without waiting for it.
  const codexFamily = name => async ({instructions, messages, tools, callTool, signal, live}) => {
    const from = performance.now(), ready = warm?.ready?.() ?? null; steps = {ready}; // only numbers, for the pace of his answers
    const base = {
      onEvent: (event, x) => { if (event === 'provider_activity' && x?.phase === 'model_inference' && !('begun' in steps)) steps.begun = Math.round(performance.now() - from); },
      model: await cloudModel(name), effort: 'low', instructions, messages, tools, callTool,
      cwd, signal, live, allowPaid: false,
    };
    const opts = warm ? {...base, clientFactory: () => warm.take()} : base;
    try {
      return (await codexTurn(opts)).text;
    } finally {
      if (warm) Promise.resolve(warm.prepare()).catch(() => {}); // errors are ignored
    }
  };
  // The claude family. No warm client is prepared for these.
  const claudeFamily = name => async ({instructions, messages, tools, callTool, signal, live}) => {
    const opts = {
      model: claudeModel(name), effort: 'low', instructions, messages, tools, callTool,
      cwd, signal, live, allowPaid: false,
    };
    return (await claudeTurn(opts)).text;
  };
  // The local model through nodeChat; full_lumos hands the request to the full Lumos.
  const localTurn = async ({instructions, messages, tools, callTool, signal, live}) => {
    const res = await nodeChat(
      [{role: 'system', content: instructions}, ...messages],
      {c: getConfig(), tools, signal, session: 'voice', priority: true, think: false, live},
    );
    const calls = res?.message?.tool_calls;
    if (Array.isArray(calls) && calls.some(tc => tc?.function?.name === 'full_lumos')) {
      await callTool('full_lumos', {});
    } else if (Array.isArray(calls) && calls[0]?.function?.name) await callTool(calls[0].function.name, calls[0].function.arguments ?? {});
    return res?.message?.content;
  };
  return Object.defineProperty({
    sol: codexFamily('sol'),
    terra: codexFamily('terra'),
    luna: codexFamily('luna'),
    astra: codexFamily('astra'),
    'claude-haiku': claudeFamily('claude-haiku'),
    'claude-sonnet': claudeFamily('claude-sonnet'),
    'claude-opus': claudeFamily('claude-opus'),
    local: localTurn,
  }, 'steps', {value: () => steps}); // no model, so it does not stand among them
}
