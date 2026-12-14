import fs from 'node:fs';

const TAIL = 512 * 1024;

/** Tokens read by the latest main-conversation reply, or 0 when unknown. */
export function contextSize(file) {
  let text;
  try {
    const handle = fs.openSync(file, 'r');
    try {
      const { size } = fs.fstatSync(handle);
      const buffer = Buffer.alloc(Math.min(size, TAIL));
      fs.readSync(handle, buffer, 0, buffer.length, size - buffer.length);
      text = buffer.toString('utf8');
    } finally { fs.closeSync(handle); }
  } catch { return 0; }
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
