// Tiny pub/sub for pushing live updates to every open browser tab (server-sent events).
const clients = new Map();

export function addClient(res,{authorized=()=>true,sessionToken=null}={}) {
  clients.set(res,{authorized,sessionToken});
  res.on('close', () => clients.delete(res));
}
export function revokeClients(sessionToken){for(const [res,client] of clients)if(client.sessionToken===sessionToken){clients.delete(res);res.end();}}
export function revalidateClients(){for(const [res,client] of clients)if(!client.authorized()){clients.delete(res);res.end();}}

// Every broadcast carries the next number as its event id. A page compares the number its
// snapshot was built at with the hello sent when its live stream opens, and reloads the
// snapshot only when something happened in between.
// The numbers restart with the server, so each run also has its own id.
let sequence = 0;
const run = Math.random().toString(36).slice(2, 10);
export const eventSequence = () => run + ':' + sequence;
export const helloLine = () => `event: hello\ndata: ${JSON.stringify({ seq: eventSequence() })}\n\n`;

// Step 18: listeners hear every broadcast (after the pages); an error in one
// listener must not come out of broadcast nor stop the others.
const listeners = new Set();
export function listen(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function broadcast(type, data) {
  const line = `id: ${++sequence}\nevent: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  revalidateClients();for (const res of clients.keys()) res.write(line);
  for (const fn of [...listeners]) { try { fn(type, data); } catch { /* a broken listener stays broken alone */ } }
}

setInterval(() => { revalidateClients();for (const res of clients.keys()) res.write(': ping\n\n'); }, 10000).unref();
