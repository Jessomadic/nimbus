// The keys of chats: bot:<id> is the first chat of an agent, t:<id> a further thread of it, room:<id> a group chat.
export const isChatKey = key => /^(bot|room|t):[1-9]\d*$/.test(String(key));
// Whether a task runs in a chat of its own agent. A task in a thread is only accepted from the agent of that thread (run-create.js).
export const inOwnChat = run => run.thread === 'bot:' + run.bot_id || /^t:[1-9]\d*$/.test(String(run.thread));
