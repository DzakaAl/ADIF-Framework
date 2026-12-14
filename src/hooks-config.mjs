// Merges ADIF's entries into the hooks JSON shape shared by Claude Code and Codex.
import { isDeepStrictEqual } from 'node:util';

const RUNTIME = /[\\/]\.adif[\\/]runtime[\\/]hook\.mjs/;
const isOurs = (handler) => typeof handler?.command === 'string' && RUNTIME.test(handler.command);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

export function parseConfig(text, file) {
  let config;
  try { config = text?.trim() ? JSON.parse(text) : {}; } catch (error) {
    throw new Error(`${file} is not valid JSON (${error.message}). Fix it and try again; nothing was changed.`);
  }
  const valid = isObject(config) && (config.hooks === undefined ||
    (isObject(config.hooks) && Object.values(config.hooks).every(Array.isArray)));
  if (!valid) throw new Error(`${file} has an unexpected structure. Nothing was changed.`);
  return config;
}

export function withoutOurHooks(config) {
  const result = structuredClone(config);
  for (const [event, groups] of Object.entries(result.hooks ?? {})) {
    const kept = groups.flatMap((group) => {
      if (!Array.isArray(group?.hooks) || !group.hooks.some(isOurs)) return [group];
      const hooks = group.hooks.filter((handler) => !isOurs(handler));
      return hooks.length ? [{ ...group, hooks }] : [];
    });
    if (kept.length) result.hooks[event] = kept;
    else delete result.hooks[event];
  }
  if (result.hooks && !Object.keys(result.hooks).length) delete result.hooks;
  return result;
}

const indentOf = (text) => /^[{[]\r?\n([ \t]+)/.exec(text ?? '')?.[1] ?? '  ';

export function addHooks(text, file, matchers, command) {
  const before = parseConfig(text, file);
  const config = withoutOurHooks(before);
  config.hooks ??= {};
  for (const [event, matcher] of Object.entries(matchers)) {
    const groups = [matcher].flat().map((value) => ({ ...(value && { matcher: value }), hooks: [{ type: 'command', command, timeout: 10 }] }));
    config.hooks[event] = [...(config.hooks[event] ?? []), ...groups];
  }
  return isDeepStrictEqual(before, config) ? text : `${JSON.stringify(config, null, indentOf(text))}\n`;
}

/** Returns the file text without ADIF, or null when ADIF had created the file. */
export function removeHooks(text, file, original) {
  const before = parseConfig(text, file);
  const config = withoutOurHooks(before);
  if (isDeepStrictEqual(before, config)) return text;
  const pristine = original === null ? {} : withoutOurHooks(parseConfig(original, file));
  if (isDeepStrictEqual(config, pristine)) return original;
  return `${JSON.stringify(config, null, indentOf(text))}\n`;
}

export const installedEvents = (config) =>
  Object.entries(config.hooks ?? {}).filter(([, groups]) => groups.some((g) => g?.hooks?.some(isOurs))).map(([event]) => event);
