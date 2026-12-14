// Finds credentials in text. Known formats are reliable; unlabelled random
// strings count only in prompts, next to a word such as "api key".
const KNOWN = [
  ['GitHub token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})/],
  ['AI provider key', /\bsk-(?:ant-|proj-|svcacct-|or-v1-)?[A-Za-z0-9_-]{32,}/],
  ['AWS access key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
  ['Google API key', /\bAIza[A-Za-z0-9_-]{35}/],
  ['Stripe live key', /\b[sr]k_live_[A-Za-z0-9]{16,}/],
  ['Slack token', /\bxox[abeprs]-[A-Za-z0-9-]{20,}/],
  ['npm token', /\bnpm_[A-Za-z0-9]{36}/],
  ['Supabase secret key', /\bsb_secret_[A-Za-z0-9_-]{20,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----|[\s\S]*)/],
  ['database password', /\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^\s:/@]*:(?!password|secret|pass|postgres|root|example|\$|<|\{|\*)[^\s@/]{6,}@(?!localhost|127\.)/i],
];
const JWT = /\beyJ[\w-]{8,}\.(eyJ[\w-]+)\.[\w-]{20,}/;
const LABEL = /(?:api[\s_-]*key|secret|token|pass(?:word|phrase)|private[\s_-]*key|credential|kunci)/i;

// Supabase "anon" tokens are meant to be public.
function isPrivateJwt(payload) {
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString()).role !== 'anon'; } catch { return true; }
}

const all = (pattern) => new RegExp(pattern.source, `${pattern.flags}g`);

export function findSecret(text) {
  for (const [name, pattern] of KNOWN) if (pattern.test(text)) return name;
  for (const match of text.matchAll(all(JWT))) if (isPrivateJwt(match[1])) return 'access token';
  return null;
}

export function looksRandom(value) {
  if (value.length < 24 || !/[a-z]/.test(value) || !/[A-Z]/.test(value)) return false;
  // Names such as PasswordResetHandlerV2 hold few digits, and those at the end.
  if ((value.slice(0, -2).match(/\d/g) ?? []).length < 2) return false;
  const counts = {};
  for (const c of value) counts[c] = (counts[c] ?? 0) + 1;
  return -Object.values(counts).reduce((sum, n) => sum + (n / value.length) * Math.log2(n / value.length), 0) > 3.8;
}

export function findSecretInPrompt(text) {
  const known = findSecret(text);
  if (known) return known;
  if (/(private[\s_-]*key|seed)\W{0,5}(?:\w+\W+){0,3}(0x)?[0-9a-f]{64}\b/i.test(text)) return 'wallet private key';
  for (const { 0: word, index } of text.matchAll(/\S+/g)) {
    if (/:\/\/|[/\\]|^sha\d|^eyJ/.test(word) || /\b0x[0-9a-f]{40}\b/i.test(word)) continue;
    const near = text.slice(Math.max(0, index - 100), index) + word;
    if (LABEL.test(near) && word.split(/[=:"'`,;()<>]/).some((part) => /^[\w-]+$/.test(part) && looksRandom(part))) return 'API key or token';
  }
  return null;
}

/** Replaces anything that looks like a credential before text is stored. */
export function redact(text) {
  let result = text;
  for (const [, pattern] of KNOWN) result = result.replace(all(pattern), '[redacted]');
  result = result.replace(all(JWT), '[redacted]');
  return result.replace(/(?<![\w/.-])[\w-]{24,}(?![\w/.])/g, (word) => (looksRandom(word) ? '[redacted]' : word));
}
