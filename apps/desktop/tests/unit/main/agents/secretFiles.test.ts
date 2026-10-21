// Secret-looking files and text (src/main/agents/secretFiles.ts, ARCHITECTURE §5.8f): a Read monitor never shows them. Every secret-looking
// fixture string is built at runtime, so this file never holds a literal match for scripts/check-privacy.mjs.
import { describe, expect, it } from 'vitest';
import { containsSecret, isSecretPath } from '../../../../src/main/agents/secretFiles';

const ROOT = '/Users/alex/Projects/harbor';

describe('isSecretPath', () => {
  it('flags env files, keys, certificates, credential stores and token files, in any case', () => {
    for (const name of [
      '.env', '.env.local', '.env.production', '.ENV', '.Env.Local', '.envrc', 'prod.env', 'App.ENV', '.dev.vars', 'kubeconfig',
      'kubeconfig.yaml', '.s3cfg', '.boto',
      'server.pem', 'server.key', 'server.KEY', 'cert.p12', 'cert.pfx', 'store.jks', 'app.keystore', 'vault.kdbx', 'AuthKey_ABC.p8',
      'putty.ppk', 'prod.tfvars', 'terraform.tfstate', 'login.keychain', 'login.keychain-db',
      'id_rsa', 'id_rsa.pub', 'Id_Rsa', 'id_ed25519', 'id_ecdsa', 'id_dsa',
      'credentials', 'credentials.json', 'My-Credentials.json', 'aws_credential_helper.sh', 'secret.txt', 'client_secret.json', 'Secrets.yaml',
      '.npmrc', '.netrc', '.pypirc', '.pgpass', '.htpasswd', '.dockercfg', '.git-credentials', '.claude.json',
      'service-account.json', 'serviceaccount-prod.json', 'service_account_key.json',
      'token.json', 'tokens.txt', '.token.yml', 'access_token.json', 'access-tokens.yaml', 'auth-token.txt', 'authtokens.json',
    ]) {
      expect(isSecretPath(`${ROOT}/${name}`), name).toBe(true);
      expect(isSecretPath(name), name).toBe(true);
    }
  });

  it("flags a Grok home's sign-in, MCP credentials and log, wherever the home is (TF 10.3)", () => {
    for (const p of ['/Users/alex/.grok/auth.json', '/Users/alex/.grok-team/AUTH.json', '/Users/alex/.grok/mcp_credentials.json',
      '/Users/alex/.grok/logs/unified.jsonl', `${ROOT}/auth.json`]) {
      expect(isSecretPath(p), p).toBe(true);
    }
    for (const p of ['/Users/alex/.grok/auth.json.lock', '/Users/alex/.grok/config.toml', '/Users/alex/.grok/sessions/x/updates.jsonl', `${ROOT}/oauth.ts`]) {
      expect(isSecretPath(p), p).toBe(false);
    }
  });

  it('flags everything inside a credentials directory', () => {
    for (const p of [
      `${ROOT}/.ssh/config`, 'a/.SSH/config', '/Users/alex/.gnupg/pubring.kbx', '/Users/alex/.aws/config', '/Users/alex/.azure/profile.json',
      '/Users/alex/.kube/config', '/Users/alex/.docker/config.json', '/Users/alex/.password-store/mail.gpg', '/Users/alex/Library/Keychains/x.db',
      'C:\\Users\\alex\\.ssh\\known_hosts',
    ]) {
      expect(isSecretPath(p), p).toBe(true);
    }
  });

  it('lets harmless look-alikes through', () => {
    for (const name of [
      'env.ts', 'environment.md', 'src/env/index.ts', 'keyboard.ts', 'keys.ts', 'monkey.ts', 'tokens.css', 'design-tokens.ts', 'tokenizer.ts',
      'README.md', 'src/berths.ts', 'id.ts', 'pem.md', 'package.json', '.envelope', 'dotenv.config.ts', 'ssh.ts', 'docs/aws.md',
      'env.d.ts', 'prod.env.example.md', 'kubeconfig.ts', 'vars.ts', 'boto.py',
    ]) {
      expect(isSecretPath(`${ROOT}/${name}`), name).toBe(false);
    }
    expect(isSecretPath('')).toBe(false);
  });
});

describe('containsSecret (check-privacy SECRET_RULES, no exemptions)', () => {
  const x = (n: number) => 'x'.repeat(n);
  it('finds every kind of credential', () => {
    const samples = [
      `const key = "${'sk-' + 'ant-'}${x(20)}"`,
      `XAI_API_KEY=${'xa' + 'i-'}${'K'.repeat(40)}`,
      `token: ${'gh' + 'p_'}${'A'.repeat(36)}`,
      `${'github' + '_pat_'}${'B'.repeat(30)}`,
      `aws_access_key_id = ${'AK' + 'IA'}${'Q'.repeat(16)}`,
      `${'xo' + 'xb-'}${'1'.repeat(12)}-abc`,
      `${'-----BEGIN ' + 'RSA PRIVATE KEY-----'}\nMIIE`,
      `${'-----BEGIN ' + 'PRIVATE KEY-----'}`,
      `jwt=${'ey' + 'J'}${x(12)}.${x(12)}.${x(12)}`,
      `Authorization: ${'Bear' + 'er '}${x(24)}`,
      `//registry.npmjs.org/:${'_auth' + 'Token'}=${x(8)}`,
    ];
    for (const s of samples) expect(containsSecret(s), s.slice(0, 12)).toBe(true);
  });

  it('does not exempt self-labelled fakes (a real project is not this repo)', () => {
    expect(containsSecret(`${'sk-' + 'ant-'}example${x(10)}`)).toBe(true);
  });

  it('passes ordinary code', () => {
    expect(containsSecret('export function freeBerths(harbor: Harbor): number {\n  return harbor.berths.filter((b) => !b.taken).length;\n}')).toBe(false);
    expect(containsSecret('npm i -g @xai-official/grok && export XAI_API_KEY=$KEY')).toBe(false);
    expect(containsSecret('const bearer = token;')).toBe(false);
    expect(containsSecret('')).toBe(false);
  });
});
