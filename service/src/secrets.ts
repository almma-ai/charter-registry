// Finds credentials pasted into a charter. A charter is public by design, so a
// key, password or token in any field must stop the save. Findings name the
// field and the kind of secret, never the secret itself.

export interface SecretFinding {
  path: string;
  kind: string;
}

const VALUE_PATTERNS: Array<[string, RegExp]> = [
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['OpenAI API key', /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/],
  ['Anthropic API key', /\bsk-ant-[A-Za-z0-9_-]{20,}\b/],
  ['AWS access key', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['Stripe secret key', /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b/],
  ['JSON Web Token', /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/],
  ['connection string with a password', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:@/]+:[^\s@/]+@/i],
];

// A field whose name says it holds a credential, with a non-empty value.
const KEY_NAME = /(?:^|[_-])(?:password|passwd|secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|private[_-]?key|client[_-]?secret|credentials?)$/i;

export function findSecrets(value: unknown, path = ''): SecretFinding[] {
  const found: SecretFinding[] = [];
  walk(value, path, found);
  return found;
}

function walk(value: unknown, path: string, found: SecretFinding[]): void {
  if (typeof value === 'string') {
    for (const [kind, re] of VALUE_PATTERNS) {
      if (re.test(value)) {
        found.push({ path: path || '(document)', kind });
        return;
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => walk(item, `${path}[${i}]`, found));
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      const childPath = path ? `${path}.${key}` : key;
      if (KEY_NAME.test(key) && child !== null && child !== '' && typeof child !== 'boolean') {
        found.push({ path: childPath, kind: `a field named "${key}"` });
        continue;
      }
      walk(child, childPath, found);
    }
  }
}
