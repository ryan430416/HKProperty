/**
 * One-shot PocketBase auth diagnostics (no secrets in output).
 * At most ONE password login attempt. Prefer auth-methods probe first.
 */
import fs from 'node:fs';
import PocketBase from 'pocketbase';

function readEnv(file) {
  const env = {};
  if (!fs.existsSync(file)) return env;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('#') || !t.includes('=')) continue;
    const i = t.indexOf('=');
    env[t.slice(0, i).trim()] = t.slice(i + 1).trim();
  }
  return env;
}

function safeErr(e) {
  const response = e?.response || e?.data || {};
  return {
    http_status: e?.status || null,
    pb_message: typeof response.message === 'string' ? response.message : null,
    pb_code: response.code ?? response.status ?? null,
    // data keys only — never values (may contain field hints)
    pb_data_keys: response.data && typeof response.data === 'object'
      ? Object.keys(response.data)
      : [],
    is_abort: Boolean(e?.isAbort)
  };
}

function classify({ http_status, pb_message, pb_code }) {
  if (http_status === 429) return 'rate_limit';
  if (http_status === 403) return 'forbidden';
  if (http_status === 401) return 'unauthorized_or_invalid_token';
  if (http_status === 400) {
    const msg = String(pb_message || '').toLowerCase();
    if (/failed to authenticate|invalid login|invalid credentials/i.test(msg)) {
      return 'auth_rejected_400_check_credentials_or_auth_method';
    }
    if (/locked|too many|throttle/i.test(msg)) return 'possible_lock_or_throttle_via_400_message';
    return 'bad_request_400_check_body_or_auth_method';
  }
  if (!http_status) return 'unknown_network_or_client';
  return `http_${http_status}`;
}

const env = { ...readEnv('.env'), ...readEnv('.env.local'), ...readEnv('.env.service.local') };
const pbUrl = env.POCKETBASE_URL || env.VITE_POCKETBASE_URL;
const out = {
  investigated_at: new Date().toISOString(),
  pocketbase_host: (() => {
    try { return new URL(pbUrl).host; } catch { return null; }
  })(),
  probes: [],
  single_login_attempt: null,
  classification: null,
  notes: []
};

// Probe 1: auth methods (no password)
try {
  const pb = new PocketBase(pbUrl);
  pb.autoCancellation(false);
  const methods = await pb.collection('hkp_staff_users').listAuthMethods();
  out.probes.push({
    name: 'listAuthMethods',
    ok: true,
    password_enabled: Boolean(methods?.password?.enabled ?? methods?.password),
    oauth2_providers: Array.isArray(methods?.oauth2?.providers) ? methods.oauth2.providers.length : null,
    mfa: Boolean(methods?.mfa?.enabled),
    otp: Boolean(methods?.otp?.enabled)
  });
} catch (e) {
  const s = safeErr(e);
  out.probes.push({ name: 'listAuthMethods', ok: false, ...s, classification: classify(s) });
}

// Probe 2: ONE admin login only (not staff + admin loop)
const role = 'admin';
const email = env.HKP_FORMAL_ADMIN_EMAIL;
const password = env.HKP_FORMAL_PASSWORD;
const emailConfigured = Boolean(email);
const passwordConfigured = Boolean(password);

out.single_login_attempt = {
  role,
  email_configured: emailConfigured,
  password_configured: passwordConfigured,
  attempted: false,
  at: null,
  result: null
};

if (!emailConfigured || !passwordConfigured) {
  out.notes.push('Missing local credential env keys; skipped password login probe.');
  out.classification = 'skipped_no_local_credentials';
} else {
  const pb = new PocketBase(pbUrl);
  pb.autoCancellation(false);
  out.single_login_attempt.attempted = true;
  out.single_login_attempt.at = new Date().toISOString();
  try {
    const auth = await pb.collection('hkp_staff_users').authWithPassword(email, password);
    out.single_login_attempt.result = {
      ok: true,
      http_status: 200,
      role: auth.record?.role || null,
      active: auth.record?.is_active !== false && auth.record?.active !== false
    };
    out.classification = 'login_succeeded_transient_prior_400_likely';
    out.notes.push('Single admin login succeeded. Prior 400 during burst of scripts is consistent with transient server rejection or lock window, not confirmed 429.');
    pb.authStore.clear();
  } catch (e) {
    const s = safeErr(e);
    out.single_login_attempt.result = {
      ok: false,
      ...s,
      classification: classify(s)
    };
    out.classification = classify(s);
    if (s.http_status === 400) {
      out.notes.push('400 on authWithPassword: treat as credential/method/body issue or PB auth rejection — do NOT label as rate_limit unless status is 429.');
    } else if (s.http_status === 429) {
      out.notes.push('Confirmed rate limit (429).');
    }
  }
}

fs.mkdirSync('docs/exports/phase3_observation', { recursive: true });
fs.writeFileSync(
  'docs/exports/phase3_observation/auth-400-investigation.json',
  JSON.stringify(out, null, 2)
);
console.log(JSON.stringify(out, null, 2));
