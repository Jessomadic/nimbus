// One usage shape for every provider: total input (cached included), the part served
// from a prompt cache, the part written to one, and output. Unsloth/llama.cpp reports
// OpenAI-style prompt_tokens; Claude and Codex arrive as inputTokens/cachedInputTokens.
export function usageTotals(u) {
  const n = value => Number.isFinite(value) && value > 0 ? value : 0;
  return {
    input: n(u?.prompt_tokens ?? u?.inputTokens),
    cached: n(u?.prompt_tokens_details?.cached_tokens ?? u?.cachedInputTokens),
    cacheWrite: n(u?.cacheWriteInputTokens),
    output: n(u?.completion_tokens ?? u?.outputTokens),
  };
}
