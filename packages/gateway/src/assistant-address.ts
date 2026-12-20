import type { Profile } from '@assistant/protocol';

type Assistant = { id: string; profile: Pick<Profile, 'name' | 'spokenName'> };
type Name = { id: string; words: string[]; alias: boolean };
type Address = { kind: 'addressed'; id: string; text: string } | { kind: 'ambiguous' | 'unknown' };

function words(text: string) {
  return [...text.matchAll(/[\p{L}\p{M}\p{N}]+/gu)].map(({ 0: value, index }) => ({
    value: value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase(),
    start: index,
    end: index + value.length
  }));
}

const switchPhrase = /^(?:(?:switch|talk|speak) to|over to)\s+/i;
const transition = /^(?:(?:and|then|now|so|okay|ok|well|alright|all right|yeah|uh|um)[\s,]+)+/i;
const uncertainTransition = /^in\s+/i;
const greeting = /^(hey|hi|hello)[\s,]+/i;
const request = /^(?:(?:can|could|would|will|do) you|please|what|who|where|when|why|how|tell|show|read|check|look|help|review|find|explain|give|take|summarize)\b/i;
const punctuation = /[,;:!?—–，。！？：、،؟]/u;

export function assistantAddress(input: string, assistants: Assistant[]): Address | undefined {
  const text = input.trim();
  const names = assistants.flatMap(({ id, profile }) => [profile.name, ...(profile.spokenName?.split(/[,，]/u) ?? [])]
    .map((name, index) => ({ id, words: words(name).map(({ value }) => value), alias: index > 0 }))
    .filter((name) => name.words.length > 0));
  const direct = addressIn(text, names);
  if (direct) return direct;
  // Transcription often includes a connective before the person being addressed.
  const continued = text.replace(transition, '');
  if (continued !== text) {
    const next = addressIn(continued, names);
    if (next) return next;
  }
  const uncertain = continued.replace(uncertainTransition, '');
  if (uncertain !== continued) return addressIn(uncertain, names, true);
}

function addressIn(text: string, names: Name[], requireAlias = false): Address | undefined {
  const command = text.match(switchPhrase);
  const call = command ? null : text.match(greeting);
  const prefix = (command || call)?.[0].length ?? 0;
  const phrase = text.slice(prefix);
  const tokens = words(phrase);
  if (!tokens.length) return command ? { kind: 'unknown' } : undefined;
  const matches = (name: Name, at: number) =>
    name.words.every((word, index) => tokens[at + index]?.value === word);
  const leading = names.filter((name) => !phrase.slice(0, tokens[0].start).trim() && matches(name, 0))
    .sort((left, right) => right.words.length - left.words.length);
  const length = leading[0]?.words.length ?? 0;
  const first = leading.filter((name) => name.words.length === length);
  const next = tokens[length];
  const afterName = length ? tokens[length - 1].end : 0;
  const separator = next && phrase.slice(afterName, next.start);
  const body = phrase.slice(afterName).replace(/^[\s,;:.!?—–，。！？：、،؟]+/u, '');
  // "And" can be transcribed as "in". Require an explicit alias, a vocative
  // comma, and a request so a sentence like "In April, check..." stays intact.
  if (requireAlias && (prefix || !length || first.some((name) => !name.alias) ||
    !separator || !/[,，、،]/u.test(separator) || !request.test(body))) return;
  const trailing = prefix ? [] : names.flatMap((name) => {
    const at = tokens.length - name.words.length;
    if (at < 1 || !matches(name, at)) return [];
    const before = phrase.slice(0, tokens[at].start);
    return /[,—–，、،]\s*$/u.test(before) ? [{ id: name.id, text: before.replace(/[,—–，、،]\s*$/u, '').trimEnd() }] : [];
  });
  const addressed = length && (!next || command || (call && !call[0].includes(',')) ||
    (separator && punctuation.test(separator)) || request.test(body)) ? first : [];
  // Avoid sending a group request to whichever assistant happened to be listening.
  if (length && (next?.value === 'and' || (separator && separator.includes('&'))) &&
      names.some((name) => !first.some(({ id }) => id === name.id) && matches(name, length + (next?.value === 'and' ? 1 : 0)))) {
    return { kind: 'ambiguous' };
  }
  if (new Set([...addressed, ...trailing].map(({ id }) => id)).size > 1) return { kind: 'ambiguous' };
  if (addressed.length) return { kind: 'addressed', id: addressed[0].id, text: next ? body : '' };
  if (trailing.length) return { kind: 'addressed', ...trailing[0] };
  if (command) return { kind: 'unknown' };
}
