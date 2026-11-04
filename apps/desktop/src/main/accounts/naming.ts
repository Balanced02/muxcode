// Alias proposal, plan label, kind, colour (docs/ARCHITECTURE.md §5.6, §2b, TF 1.11, DESIGN §2).

import type { Account, AccountIdentity } from '@shared/models';
import { ACCOUNT_COLORS, ALIAS_RE } from '@shared/accounts';

// Alias style (DESIGN §2, ARCHITECTURE §5.6): default profile -> 'claude'; a shell alias -> its name ('claude-work');
// otherwise 'claude-<slug>' with slug from the org name (team/enterprise), the email domain label (non-public domains),
// else 'personal', then '2', '3', … on collision. Result always matches ALIAS_RE and is not in `taken`.

const ALIAS_MAX = 32;
const PREFIX = 'claude-';

/** Mailbox providers whose domain says nothing about the account (TF 1.11), matched on the registrable label. */
const PUBLIC_MAIL_LABELS = new Set([
  'gmail', 'googlemail', 'outlook', 'hotmail', 'live', 'msn', 'icloud', 'me', 'mac', 'yahoo', 'ymail', 'rocketmail', 'aol', 'proton',
  'protonmail', 'pm', 'gmx', 'mail', 'zoho', 'zohomail', 'fastmail', 'hey', 'yandex', 'qq', '163', '126', 'tutanota', 'tuta', 'duck',
  'hushmail', 'mailbox', 'posteo', 'web', 't-online', 'orange', 'free', 'laposte', 'libero', 'btinternet', 'comcast', 'att', 'verizon',
  'sbcglobal', 'naver', 'daum', 'seznam', 'rambler', 'inbox', 'email', 'skiff', 'startmail', 'runbox',
]);

/** Second-level labels under a ccTLD that are part of the public suffix (acme.co.uk -> acme). */
const SECOND_LEVEL_SUFFIXES = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'gv', 'ltd', 'plc']);

/** Legal-form suffixes stripped from an organisation name (TF 1.11 plus common equivalents). */
const LEGAL_SUFFIX_RE = /[\s,.]+(limited|ltd|inc|incorporated|llc|l\.l\.c|llp|gmbh|pbc|corp|corporation|co|company|plc|pty|pte|ag|sa|sas|sarl|bv|nv|ab|oy|as|aps|kk|srl|spa|s\.a|s\.l)\.?$/i;

/** Lowercase kebab slug: diacritics removed, runs of other characters -> '-', trimmed, at most `max` chars (cut at a '-'). */
export function kebab(s: string, max = ALIAS_MAX): string {
  let out = s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (out.length > max) {
    const cut = out.slice(0, max);
    const dash = cut.lastIndexOf('-');
    out = (dash >= Math.floor(max / 2) ? cut.slice(0, dash) : cut).replace(/-+$/, '');
  }
  return out;
}

/** `Acme Ltd` -> `acme`; `Work Example Limited` -> `work-example`; personal org names ("<email>'s Organization") -> undefined. */
export function orgSlug(organizationName: string | undefined, max = ALIAS_MAX - PREFIX.length): string | undefined {
  if (!organizationName) return undefined;
  if (/'s organi[sz]ation$/i.test(organizationName.trim())) return undefined;
  let name = organizationName.trim();
  for (let i = 0; i < 3; i++) {
    const next = name.replace(LEGAL_SUFFIX_RE, '').trim();
    if (next === name || next === '') break;
    name = next;
  }
  return kebab(name, max) || undefined;
}

/** Registrable label of a domain: `mail.acme.co.uk` -> `acme`, `acme.example` -> `acme`; undefined for a single label. */
export function registrableLabel(domain: string): string | undefined {
  const labels = domain.toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length < 2) return undefined;
  const tld = labels[labels.length - 1];
  const second = labels[labels.length - 2];
  if (labels.length >= 3 && tld.length === 2 && SECOND_LEVEL_SUFFIXES.has(second)) return labels[labels.length - 3];
  return second;
}

/** Registrable label of an email's domain (see registrableLabel), or undefined when there is none. */
export function emailDomainLabel(email: string | undefined): string | undefined {
  const at = email?.lastIndexOf('@') ?? -1;
  if (!email || at < 0) return undefined;
  return registrableLabel(email.slice(at + 1));
}

export function isPublicMailDomain(email: string | undefined): boolean {
  const label = emailDomainLabel(email);
  return label !== undefined && PUBLIC_MAIL_LABELS.has(label);
}

/** Alias from a shell alias / function name: kept as is when it matches ALIAS_RE, else lowercased and kebab-cased. */
export function sanitizeAlias(name: string): string {
  if (ALIAS_RE.test(name)) return name;
  return kebab(name, ALIAS_MAX);
}

/**
 * The slug part of 'claude-<slug>' for a non-default, non-alias profile (TF 1.11 steps 2–4); `dirPrefix` is what a dir's basename loses
 * (`.claude-` for a Claude profile, `.grok-` for a Grok home).
 */
function identitySlug(identity: AccountIdentity, configDir: string | null, dirPrefix = /^\.?claude[-_]?/i, prefix = PREFIX): string {
  const max = ALIAS_MAX - prefix.length;
  if (accountKind(identity) === 'organization') {
    const org = orgSlug(identity.organizationName, max);
    if (org) return org;
  }
  if (identity.email) {
    const label = emailDomainLabel(identity.email);
    if (label && !PUBLIC_MAIL_LABELS.has(label)) return kebab(label, max) || 'personal';
    return 'personal';
  }
  if (configDir) {
    const base = configDir.split('/').filter(Boolean).pop() ?? '';
    const suffix = kebab(base.replace(dirPrefix, ''), max);
    if (suffix) return suffix;
  }
  return 'personal';
}

export function proposeAlias(i: { aliasName?: string; configDir: string | null; identity: AccountIdentity }, taken: string[]): string {
  const used = new Set(taken);
  let base: string;
  if (i.aliasName !== undefined && sanitizeAlias(i.aliasName) !== '') base = sanitizeAlias(i.aliasName);
  else if (i.configDir === null) base = 'claude';
  else base = `${PREFIX}${identitySlug(i.identity ?? {}, i.configDir)}`;
  if (ALIAS_RE.test(base) && !used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${PREFIX}${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

const GROK_PREFIX = 'grok-';

/**
 * Grok's alias style (§5.6): the default home (`configDir` null, `~/.grok`) -> 'grok'; any other home -> 'grok-<slug>', the slug from
 * the team name, else the email's domain label (not a public mailbox), else the home's folder name without `.grok-`, else 'personal';
 * then 'grok-2', 'grok-3', … on collision. Matches ALIAS_RE and is not in `taken`.
 */
export function proposeGrokAlias(i: { configDir: string | null; identity: AccountIdentity }, taken: string[]): string {
  const used = new Set(taken);
  const base = i.configDir === null ? 'grok' : `${GROK_PREFIX}${identitySlug(i.identity ?? {}, i.configDir, /^\.?grok[-_]?/i, GROK_PREFIX)}`;
  if (ALIAS_RE.test(base) && !used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${GROK_PREFIX}${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** slugForDir for a Grok home (`<newGrokAccountDirPrefix><slug>`): `grok-work` -> `work`, `grok` -> `account`; unique against `.grok-*`. */
export function grokSlugForDir(alias: string, existing: string[]): string {
  const stripped = /^grok$/i.test(alias) ? '' : alias.replace(/^grok[-_]/i, '');
  const base = kebab(stripped, 40) || 'account';
  const used = new Set<string>();
  for (const e of existing) {
    const name = e.split('/').filter(Boolean).pop() ?? e;
    used.add(name);
    const m = /^\.grok-(.+)$/.exec(name);
    if (m) used.add(m[1]);
  }
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base}-${n}`;
    if (!used.has(s)) return s;
  }
}

const COPILOT_PREFIX = 'copilot-';

/**
 * Copilot's alias style: the default home (`configDir` null, `~/.copilot`) -> 'copilot'; any other home -> 'copilot-<slug>', the slug from
 * the team name, else the email's domain label (not a public mailbox), else the home's folder name without `.copilot-` / `copilot-`, else
 * 'personal'; then 'copilot-2', 'copilot-3', … on collision. Matches ALIAS_RE and is not in `taken`.
 */
export function proposeCopilotAlias(i: { configDir: string | null; identity: AccountIdentity }, taken: string[]): string {
  const used = new Set(taken);
  const base = i.configDir === null ? 'copilot' : `${COPILOT_PREFIX}${identitySlug(i.identity ?? {}, i.configDir, /^\.?copilot[-_]?/i, COPILOT_PREFIX)}`;
  if (ALIAS_RE.test(base) && !used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${COPILOT_PREFIX}${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** slugForDir for a Copilot home (`<newCopilotAccountDirPrefix><slug>`): `copilot-work` -> `work`, `copilot` -> `account`; unique against `.copilot-*`. */
export function copilotSlugForDir(alias: string, existing: string[]): string {
  const stripped = /^copilot$/i.test(alias) ? '' : alias.replace(/^copilot[-_]/i, '');
  const base = kebab(stripped, 40) || 'account';
  const used = new Set<string>();
  for (const e of existing) {
    const name = e.split('/').filter(Boolean).pop() ?? e;
    used.add(name);
    const m = /^\.copilot-(.+)$/.exec(name);
    if (m) used.add(m[1]);
  }
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base}-${n}`;
    if (!used.has(s)) return s;
  }
}

const CODEX_PREFIX = 'codex-';

/**
 * Codex's alias style: the default home (`configDir` null, `~/.codex`) -> 'codex'; any other home -> 'codex-<slug>', the slug from the
 * workspace name, else the email's domain label (not a public mailbox), else the home's folder name without `.codex-` / `codex-`, else
 * 'personal'; then 'codex-2', 'codex-3', … on collision. Matches ALIAS_RE and is not in `taken`.
 */
export function proposeCodexAlias(i: { configDir: string | null; identity: AccountIdentity }, taken: string[]): string {
  const used = new Set(taken);
  const base = i.configDir === null ? 'codex' : `${CODEX_PREFIX}${identitySlug(i.identity ?? {}, i.configDir, /^\.?codex[-_]?/i, CODEX_PREFIX)}`;
  if (ALIAS_RE.test(base) && !used.has(base)) return base;
  for (let n = 2; ; n++) {
    const candidate = `${CODEX_PREFIX}${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** slugForDir for a Codex home (`<newCodexAccountDirPrefix><slug>`): `codex-work` -> `work`, `codex` -> `account`; unique against `.codex-*`. */
export function codexSlugForDir(alias: string, existing: string[]): string {
  const stripped = /^codex$/i.test(alias) ? '' : alias.replace(/^codex[-_]/i, '');
  const base = kebab(stripped, 40) || 'account';
  const used = new Set<string>();
  for (const e of existing) {
    const name = e.split('/').filter(Boolean).pop() ?? e;
    used.add(name);
    const m = /^\.codex-(.+)$/.exec(name);
    if (m) used.add(m[1]);
  }
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base}-${n}`;
    if (!used.has(s)) return s;
  }
}

function tierMultiplier(...tiers: (string | undefined)[]): string | undefined {
  for (const t of tiers) {
    const m = t ? /max_(\d+)x/i.exec(t) : null;
    if (m) return `${m[1]}x`;
  }
  return undefined;
}

/** `claude_max` or `Claude Max` or `max` -> `max`. */
function normalizeType(s: string | undefined): string | undefined {
  return s?.toLowerCase().replace(/^claude[_ ]/, '').trim() || undefined;
}

/** Plan badge (TF 1.11): "Max 20x", "Max 5x", "Pro", "Team · 5x seat", "Enterprise"; undefined when the plan is unknown. */
export function planLabel(identity: AccountIdentity): string | undefined {
  const type = normalizeType(identity.organizationType) ?? normalizeType(identity.subscriptionType);
  switch (type) {
    case 'max': {
      const x = tierMultiplier(identity.organizationRateLimitTier, identity.userRateLimitTier);
      return x ? `Max ${x}` : 'Max';
    }
    case 'pro':
      return 'Pro';
    case 'team': {
      const seat = tierMultiplier(identity.userRateLimitTier);
      return seat ? `Team · ${seat} seat` : 'Team';
    }
    case 'enterprise': {
      const seat = tierMultiplier(identity.userRateLimitTier);
      return seat ? `Enterprise · ${seat} seat` : 'Enterprise';
    }
    default:
      return undefined;
  }
}

/** claude_max / claude_pro (and free) = personal; claude_team / claude_enterprise = organization (TF 1.11). */
export function accountKind(identity: AccountIdentity): Account['kind'] {
  const type = normalizeType(identity.organizationType) ?? normalizeType(identity.subscriptionType);
  if (type === 'team' || type === 'enterprise') return 'organization';
  if (type === 'max' || type === 'pro' || type === 'free') return 'personal';
  return 'unknown';
}

/** Account colours in assignment order: DESIGN §2 ACCOUNT_COLORS (supersedes the TF 7.4 palette). */
export const ACCOUNT_PALETTE: string[] = [...ACCOUNT_COLORS];

/** Colour for the n-th account (0-based): ACCOUNT_COLORS[n % 6] (§2b). */
export function colorForIndex(n: number): string {
  const i = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  return ACCOUNT_PALETTE[i % ACCOUNT_PALETTE.length];
}

/**
 * Dir slug for a new account (TF 1.2): the alias without its `claude-` / `claude_` / `cc-` prefix, kebab-cased ('account' when nothing is
 * left), then `-2`, `-3`, … until `.claude-<slug>` collides with nothing in `existing`. `existing` may hold slugs, dir basenames
 * (`.claude-work`) or full paths; all three forms are compared.
 */
export function slugForDir(alias: string, existing: string[]): string {   // "work" -> ".claude-work" suffix uniqueness
  const stripped = /^claude$/i.test(alias) ? '' : alias.replace(/^(claude[-_]|cc[-_])/i, '');
  const base = kebab(stripped, 40) || 'account';
  const used = new Set<string>();
  for (const e of existing) {
    const name = e.split('/').filter(Boolean).pop() ?? e;
    used.add(name);
    const m = /^\.claude-(.+)$/.exec(name);
    if (m) used.add(m[1]);
  }
  if (!used.has(base)) return base;
  for (let n = 2; ; n++) {
    const s = `${base}-${n}`;
    if (!used.has(s)) return s;
  }
}
