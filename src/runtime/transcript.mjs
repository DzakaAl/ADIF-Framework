import fs from 'node:fs';

const TAIL = 512 * 1024;

function tailOf(file) {
  try {
    const handle = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(handle);
      const buffer = Buffer.alloc(Math.min(size, TAIL));
      fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
      return buffer.toString('utf8');
    } finally { fs.closeSync(handle); }
  } catch { return ''; }
}

/** Tokens read by the latest main-conversation reply, or 0 when unknown. */
export function contextSize(file) {
  const text = tailOf(file);
  for (const line of text.split('\n').reverse()) {
    if (!line.includes('"usage"')) continue;
    try {
      const { type, isSidechain, message } = JSON.parse(line);
      if (type !== 'assistant' || isSidechain || !message?.usage) continue;
      const { input_tokens = 0, cache_read_input_tokens = 0, cache_creation_input_tokens = 0 } = message.usage;
      const total = input_tokens + cache_read_input_tokens + cache_creation_input_tokens;
      if (total) return total;
    } catch { /* a partial first line */ }
  }
  return 0;
}

const VERDICT = /^[\s*_`>-]*Verdict[:\s*_]*(PASS|FAIL|INCOMPLETE)[\s*_`.]*$/;
const textOf = (content) => typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((part) => typeof part === 'string' ? part : textOf(part?.text ?? part?.content)).join('\n') : '';

/**
 * True when the last QA verdict after the given time (ms) is exactly PASS. Only member
 * reports count: results of Agent calls and plain user-side notifications, never the
 * output of Read or Bash, which can quote a policy that contains the word.
 */
export function qaPassedSince(file, since) {
  let agentCalls = new Set(), last = null;
  for (const line of tailOf(file).split('\n')) {
    if (!line.includes('Verdict') && !line.includes('"Agent"') && !line.includes('"Task"')) continue;
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry.isSidechain) continue;
    const content = entry.message?.content;
    if (entry.type === 'assistant' && Array.isArray(content)) {
      for (const part of content) if (part?.type === 'tool_use' && ['Agent', 'Task'].includes(part.name)) agentCalls.add(part.id);
    } else if (entry.type === 'user' && Date.parse(entry.timestamp) > since) {
      const parts = Array.isArray(content) ? content : [{ type: 'text', text: content }];
      for (const part of parts) {
        if (part?.type === 'tool_result' && !agentCalls.has(part.tool_use_id)) continue;
        for (const row of textOf(part?.type === 'tool_result' ? part.content : part?.text).split('\n')) {
          const verdict = VERDICT.exec(row)?.[1];
          if (verdict) last = verdict;
        }
      }
    }
  }
  return last === 'PASS';
}
