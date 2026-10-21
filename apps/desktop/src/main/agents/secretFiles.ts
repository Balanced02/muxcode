// Secret-looking files and text (ARCHITECTURE §5.8f). A Read monitor shows a file's lines from disk (readWindow.ts), and never for a file
// whose name says it holds credentials, nor for lines that look like one. Both checks are heuristics that lean towards hiding: a file
// called `secret-santa.md` shows "contents hidden", which costs nothing, while a key on an agent's monitor (and in a screenshot of it)
// would cost a lot. Pure: no I/O.

/** Directories whose whole contents are credentials (any path segment, case-insensitive). */
const SECRET_DIRS: ReadonlySet<string> = new Set(['.ssh', '.gnupg', '.aws', '.azure', '.kube', '.docker', '.password-store', 'keychains']);

/** Basenames (lowercased) of files that hold credentials. */
const SECRET_NAMES: readonly RegExp[] = [
  /^\.env(\..*)?$/,
  /\.env$/,                                                   // prod.env, app.env: dotenv files by another name (compose env_file)
  /^\.envrc$/,
  /^\.dev\.vars$/,                                            // Cloudflare Workers' local secrets
  /^kubeconfig(\.(ya?ml|json|conf))?$/,                        // a cluster's certificates and tokens, outside ~/.kube
  /^\.(s3cfg|boto)$/,                                          // S3 and gsutil keys
  /\.(pem|key|p12|pfx|jks|keystore|kdbx|p8|ppk|tfvars|tfstate|keychain|keychain-db)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/,
  /credential/,
  /secret/,
  /^\.(npmrc|netrc|pypirc|pgpass|htpasswd|dockercfg|git-credentials)$/,
  /^\.claude\.json$/,
  /^auth\.json$/,                                             // a Grok home's sign-in (TF 10.3); mcp_credentials.json is /credential/
  /^unified\.jsonl$/,                                         // a Grok home's log: token prefixes and the user id (TF 10.3)
  /^service[-_]?account.*\.json$/,
  /^(\.?tokens?|access[-_]?tokens?|auth[-_]?tokens?)\.(json|txt|ya?ml)$/,
];

/**
 * Whether a path names a secrets file: any segment is a credentials directory (.ssh, .aws, …), or the file name matches a secrets
 * pattern (.env*, *.env, *.pem, *.key, id_rsa*, *credential*, *secret*, .npmrc, .netrc, kubeconfig, …). Case-insensitive; `/` and `\` both
 * separate.
 */
export function isSecretPath(p: string): boolean {
  if (typeof p !== 'string' || p === '') return false;
  const segments = p.toLowerCase().split(/[/\\]+/).filter(Boolean);
  if (segments.some((s) => SECRET_DIRS.has(s))) return true;
  const base = segments.at(-1) ?? '';
  return SECRET_NAMES.some((re) => re.test(base));
}

// The credential rules of scripts/check-privacy.mjs SECRET_RULES, in the same order. Unlike the script, nothing is exempt: the script
// lets the repo's own self-labelled fakes through, but a file on an agent's monitor is somebody's real project.
const SECRET_TEXT: readonly RegExp[] = [
  /\bsk-ant-[A-Za-z0-9_-]{8,}/,                                              // anthropic key
  /\bxai-[A-Za-z0-9]{20,}/,                                                  // xai key
  /\bgh[pousr]_[A-Za-z0-9]{16,}\b/,                                          // github token
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/,                                        // github fine-grained token
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,                                           // aws access key id
  /\bxox[baprs]-[A-Za-z0-9-]{10,}/,                                          // slack token
  /-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/,                                 // private key
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,            // json web token
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{16,}=*/,                                  // bearer header
  /_authToken\s*=\s*\S+/,                                                    // npm auth token
];

/** Whether text holds something that looks like a credential (check-privacy's SECRET_RULES, with no exemptions). */
export function containsSecret(text: string): boolean {
  return typeof text === 'string' && text !== '' && SECRET_TEXT.some((re) => re.test(text));
}
