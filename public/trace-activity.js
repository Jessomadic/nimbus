// Presentation only: describe the recorded action without changing or replaying it.
export const traceToolName = step => step.tool || String(step.text || '').match(/^([\w.:-]+)\(/)?.[1] || '';
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const clip = (value, limit = 115) => {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text.length > limit ? text.slice(0, limit - 1).trimEnd() + '…' : text;
};
const pretty = value => String(value || '').replace(/^mcp__/, '').replace(/__/g, ' · ').replace(/_/g, ' ');

export function traceInput(step) {
  if (record(step.input)) return step.input;
  if (record(step.args)) return step.args;
  const text = String(step.text || ''), start = text.indexOf('(');
  if (start < 0) return {};
  const source = text.slice(start + 1, text.endsWith(')') ? -1 : undefined);
  try { const value = JSON.parse(source); return record(value) ? value : {}; } catch {}
  // Retained traces cut arguments at 120 characters. Read only successive,
  // top-level scalar fields, never a property embedded inside a task string.
  const input = {};
  let rest = source.trimStart();
  if (!rest.startsWith('{')) return input;
  rest = rest.slice(1).trimStart();
  while (rest) {
    const key = rest.match(/^("(?:[^"\\]|\\.)*")\s*:\s*/);
    if (!key) break;
    let name;
    try { name = JSON.parse(key[1]); } catch { break; }
    rest = rest.slice(key[0].length);
    const scalar = rest.match(/^("(?:[^"\\]|\\.)*"|-?\d+(?:\.\d+)?|true|false|null)\s*([,}])/);
    if (scalar) {
      try { Object.defineProperty(input, name, {value: JSON.parse(scalar[1]), enumerable: true, configurable: true}); } catch { break; }
      if (scalar[2] === '}') break;
      rest = rest.slice(scalar[0].length).trimStart();
      continue;
    }
    if (rest.startsWith('"')) {
      // A partial final string is useful context, but keep its ellipsis explicit.
      const partial = rest.match(/^"((?:[^"\\]|\\.)*)/)[1];
      for (let trim = 0; trim <= Math.min(6, partial.length); trim++) {
        try {
          const value = JSON.parse('"' + partial.slice(0, partial.length - trim) + '"');
          Object.defineProperty(input, name, {value: value + '…', enumerable: true, configurable: true});
          break;
        } catch {}
      }
    }
    break;
  }
  return input;
}

// A file as "name in folder", so long paths keep the part that tells files apart.
const fileRef = p => { const parts = String(p || '').replace(/\\/g, '/').split('/').filter(Boolean); const base = parts.at(-1) || ''; return parts.length > 1 ? base + ' in ' + parts.at(-2) : base; };
const baseName = p => String(p || '').replace(/["']/g, '').replace(/\\/g, '/').split('/').filter(Boolean).at(-1) || '';
const fromChar = n => Number.isSafeInteger(Number(n)) && Number(n) > 0 ? ', from character ' + Number(n).toLocaleString('en-US') : '';
const unquote = v => String(v || '').replace(/^['"]|['"]$/g, '');
// Commands are summarized by what they do: many share the same opening characters.
function describeCommand(command) {
  const cmd = String(command || '').slice(0, 16384).replace(/^\s*(?:(?:cd|Set-Location|pushd)\s+(?:"[^"]*"|'[^']*'|[^;&\s]+)\s*(?:;|&&)\s*)+/i, '');
  const tests = cmd.match(/\bnode\b[^|;]*?--test\b([^|;\r\n]*)/i);
  if (tests) {
    const files = [...new Set((tests[1].match(/"[^"]+\.[cm]?[jt]s"|'[^']+\.[cm]?[jt]s'|[^\s"']+\.[cm]?[jt]s\b/g) || []).map(baseName))];
    if (files.length) return 'Running tests: ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ' and ' + (files.length - 3) + ' more' : '');
  }
  if (/\bnode\s+(?:--[\w-]+\s+)*-e\b/i.test(cmd)) {
    const files = [...new Set((cmd.match(/[\w.-]+\.(?:[cm]?js|json|md|txt|tap|log|ya?ml|patch)\b/g) || []).filter(f => !/^(?:fs|path|console|JSON|process|Object|Math)\./.test(f)))];
    // Recognize the Builder's common readFileSync + split + for-loop form.
    // A slice on an individual line is a character range, not a line range.
    if (files.length === 1 && /\breadFileSync\(/.test(cmd) && /\.split\(['"]\\n['"]\)/.test(cmd) && !/\b(?:write|append|rename|unlink|mkdir|rm|exec|spawn|copyFile)\w*\(/.test(cmd)) {
      const ranges = [...cmd.matchAll(/for\s*\(\s*let\s+(\w+)\s*=\s*(\d+)\s*;\s*\1\s*<\s*(\d+)\s*;\s*\1\+\+\s*\)/g)]
        .filter(([, , a, b]) => +b > +a).map(([, , a, b]) => (+a + 1) + '–' + b);
      if (ranges.length) return 'Reading lines ' + ranges.slice(0, 3).join(', ') + ' of ' + files[0];
      const pattern = cmd.match(/\/([^/\r\n]{1,100})\/[ig]*\.test\(/);
      if (pattern) return 'Searching ' + files[0] + ' for ' + clip(pattern[1], 60);
    }
    return 'Running a Node script' + (files.length ? ' on ' + files.slice(0, 3).join(', ') : '');
  }
  const read = cmd.match(/\b(?:Get-Content|gc|cat|type)\s+(?:(?:-LiteralPath|-Path)\s+)?("[^"]+"|'[^']+'|[^\s|;]+)/i);
  const search = cmd.match(/\b(?:Select-String|sls|findstr)\s+([^\r\n;]+)/i)?.[1];
  if (search) {
    const path = search.match(/-(?:Literal)?Path\s+("[^"]+"|'[^']+'|[^\s|;]+)/i)?.[1] || read?.[1];
    const pattern = search.match(/-Pattern\s+("[^"]+"|'[^']+'|[^\s|;]+)/i)?.[1] || search.match(/^("[^"]+"|'[^']+'|[^-\s|;]\S*)/)?.[1];
    if (path && pattern) return 'Searching ' + baseName(path) + ' for ' + clip(unquote(pattern), 60);
  }
  if (read) {
    const file = baseName(read[1]);
    const range = cmd.match(/\|\s*Select-Object\s+-Skip\s+(\d+)\s+-First\s+(\d+)/i);
    if (range) return 'Reading lines ' + (+range[1]+1) + '–' + (+range[1]+ +range[2]) + ' of ' + file;
    const edge = cmd.match(/(?:\|\s*Select-Object\s+)?-(First|Last|Tail|TotalCount)\s+(\d+)/i);
    if (edge) return 'Reading the ' + (/^(Last|Tail)$/i.test(edge[1]) ? 'last ' : 'first ') + edge[2] + ' lines of ' + file;
    if (!/[;|]/.test(cmd)) return 'Reading ' + file;
  }
  let m;
  if ((m = cmd.match(/^\s*git\s+([\w-]+)\s*(.*)$/i))) return `Running git ${m[1]}` + (m[2] ? ': ' + clip(m[2], 80) : '');
  if ((m = cmd.match(/Get-FileHash\b(?:\s+-Algorithm\s+\S+)?\s+(?:-Path\s+)?([^|;]+)/i))) return 'Hashing ' + clip(m[1].split(',').map(f => baseName(f.trim())).filter(Boolean).join(', '), 90);
  return 'Running a command' + (cmd.trim() ? ': ' + clip(cmd) : '');
}

export function describeTraceStep(step) {
  const tool = traceToolName(step), input = traceInput(step);
  // Recorded from the full arguments; waiting changes over time, so it is computed live.
  if (typeof step.label === 'string' && step.label && tool !== 'worker_result') return step.label;
  const detail = value => { const text = clip(value); return text ? ': ' + text : ''; };
  const task = Number.isSafeInteger(Number(input.runId)) && Number(input.runId) > 0 ? 'task #' + input.runId : 'the delegated task';
  const path = input.path || input.file_path || input.repoPath;
  switch (tool) {
    case 'team_status': return 'Checking team progress' + (input.includeRecent ? ' and recent work' : '');
    case 'task_history': return input.callId ? 'Retrieving saved tool evidence' + (input.runId ? ' for ' + task : '') + fromChar(input.offset) : input.runId ? 'Reviewing ' + task + '’s history' : 'Reviewing recent task history';
    case 'tool_catalog': return 'Finding available tools' + detail(pretty(input.query));
    case 'ask_worker': return 'Handing off work' + detail(input.task);
    case 'worker_result': return (step.state === 'waiting' && step.waitReason !== 'approval' ? 'Waiting for ' + task : 'Checking ' + task + '’s progress and result');
    case 'update_plan': return 'Updating the work plan' + detail((Array.isArray(input.steps) ? input.steps.find(item => item?.status === 'in_progress')?.step : '') || input.explanation);
    case 'self_update': return (Object.hasOwn(updateActions, input.action) ? updateActions[input.action] : 'Managing a Nimbus update');
    case 'read_file': return path ? 'Reading ' + fileRef(path) + fromChar(input.offset) : 'Reading a file';
    case 'write_file': return path ? 'Writing ' + fileRef(path) : 'Writing a file';
    case 'list_files': return 'Listing files' + detail(path);
    case 'apply_patch': { const n = Array.isArray(input.edits) ? input.edits.length : 0; return input.edits?.[0]?.path ? 'Applying code changes to ' + baseName(input.edits[0].path) + (n > 1 ? ` and ${n - 1} more file${n > 2 ? 's' : ''}` : '') : 'Applying code changes'; }
    case 'shell': case 'exec_command': return describeCommand(input.command || input.cmd);
    case 'run_checks': { const files = Array.isArray(input.files) ? input.files.map(baseName).filter(Boolean) : []; if (files.length) return 'Running checks: ' + files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : ''); if (input.script) return 'Running checks: npm run ' + input.script; break; }
    case 'write_stdin': return (input.terminate ? 'Stopping a command' : input.chars ? 'Sending input to a command' : 'Collecting command output');
    case 'view_image': return 'Inspecting an image' + detail(path);
    case 'skills': return 'Finding available skills';
    case 'capabilities': return 'Checking available capabilities';
    case 'connector_inventory': return 'Checking connected apps and tools';
    case 'shared_note': return (Object.hasOwn(input, 'content') ? 'Saving shared project notes' : 'Reading shared project notes') + detail(input.key);
    case 'request_tool': return 'Requesting a new capability' + detail(input.title || input.toolName);
    case 'tool_request_status': return 'Checking capability development progress';
    case 'request_user_input': return 'Resolving a question' + detail(input.questions?.[0]?.title || input.questions?.[0]?.question);
    case 'browser': return (Object.hasOwn(browserActions, input.action) ? browserActions[input.action] : 'Using the browser') + detail(input.url || input.name || input.key);
  }
  if (Object.hasOwn(descriptions, tool)) return descriptions[tool] + detail(input.query || input.url || path || input.name || input.script);
  if (!tool) return String(step.text || 'Working');
  // New and connector tools remain inspectable without inventing their purpose.
  return 'Using ' + pretty(tool) + detail(input.title || input.query || input.url || path);
}

const updateActions = {status: 'Checking Nimbus update status', snapshot: 'Saving a Nimbus source snapshot', validate: 'Validating the Nimbus update', apply: 'Scheduling the Nimbus update after active tasks finish'};
const browserActions = {open: 'Opening a web page', navigate: 'Navigating to a web page', tabs: 'Checking browser tabs', snapshot: 'Reading a web page', click: 'Clicking a page control', fill: 'Filling a page field', press: 'Pressing a key', select: 'Selecting a page option', back: 'Going back a page', screenshot: 'Capturing a page screenshot', close: 'Closing a browser tab'};
const descriptions = {
    code_search: 'Searching project code', project_map: 'Inspecting the project structure', dependency_graph: 'Mapping project dependencies', change_impact: 'Checking which code a change affects',
    test_discover: 'Finding project checks', run_checks: 'Running project checks', try_faults: 'Trying deliberate faults in a copy', security_scan: 'Checking code for security issues',
    git_inspect: 'Checking repository status', git_diff: 'Reviewing code changes', git_commit_plan: 'Preparing a commit plan', git_sync_plan: 'Checking repository sync status', git_push_preflight: 'Checking whether changes are ready to push',
    github_pr_inspect: 'Inspecting a pull request', github_actions_inspect: 'Inspecting build and test results',
    host_snapshot: 'Checking system resources', process_inspect: 'Inspecting running processes', service_inspect: 'Checking service status', health_probe: 'Checking service health', log_read: 'Reading a log', file_manifest: 'Checking files and integrity', artifact_inventory: 'Finding saved artifacts',
    research_search: 'Searching sources', research_fetch: 'Reading a source', scholar_search: 'Searching research papers', knowledge_search: 'Searching saved knowledge', evidence_audit: 'Checking claims against evidence', document_compare: 'Comparing documents', check_links: 'Checking source links', citation_format: 'Formatting source citations'
};

export function traceTechnicalDetails(step) {
  const input = record(step.input) ? step.input : record(step.args) ? step.args : null;
  return input ? traceToolName(step) + '(' + JSON.stringify(input, null, 2) + ')' : String(step.text || traceToolName(step));
}
