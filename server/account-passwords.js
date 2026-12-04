import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const KEY_BYTES = 32;
const SALT_BYTES = 16;
const SCRYPT = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
const PROFILE = 'scrypt-32768-8-3';
const ATTEMPT_WINDOW = 15 * 60 * 1000;
const ATTEMPT_LIMIT = 8;
let activeDerivations = 0;

export const MIN_ACCOUNT_PASSWORD = 12;
export const MAX_ACCOUNT_PASSWORD = 128;

export function validAccountPassword(password) {
  if (typeof password !== 'string' || password.length > MAX_ACCOUNT_PASSWORD * 2
      || !password.isWellFormed() || !password.trim()) return false;
  const length = [...password].length;
  return length >= MIN_ACCOUNT_PASSWORD && length <= MAX_ACCOUNT_PASSWORD;
}

async function derivePassword(password, salt) {
  if (activeDerivations >= 2) {
    throw Object.assign(new Error('Password verification is busy'), { code: 'account-password-busy' });
  }
  activeDerivations++;
  try {
    return await derive(password, salt, KEY_BYTES, SCRYPT);
  } finally {
    activeDerivations--;
  }
}

export async function hashAccountPassword(password) {
  const salt = randomBytes(SALT_BYTES);
  const hash = await derivePassword(password, salt);
  return [PROFILE, salt.toString('hex'), hash.toString('hex')].join('$');
}

export async function matchesAccountPassword(password, saved) {
  if (!validAccountPassword(password) || typeof saved !== 'string') return false;
  const [profile, salt, hash, extra] = saved.split('$');
  if (profile !== PROFILE || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(hash) || extra !== undefined) return false;
  const actual = await derivePassword(password, Buffer.from(salt, 'hex'));
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}

export function readAccountPassword(db, username) {
  return db.prepare('SELECT password_hash FROM account_passwords WHERE username = ?').bind(username).first('password_hash');
}

export function recordPasswordAttempt(db, username, time) {
  return db.prepare(`
    INSERT INTO account_password_attempts (username, window_started_at, attempts) VALUES (?1, ?2, 1)
    ON CONFLICT(username) DO UPDATE SET
      window_started_at = CASE WHEN window_started_at <= ?3 THEN ?2 ELSE window_started_at END,
      attempts = CASE WHEN window_started_at <= ?3 THEN 1 ELSE attempts + 1 END
    WHERE window_started_at <= ?3 OR attempts < ?4
    RETURNING window_started_at
  `).bind(username, time, time - ATTEMPT_WINDOW, ATTEMPT_LIMIT).first();
}

export function clearPasswordAttempts(db, username, attempt) {
  return db.prepare('DELETE FROM account_password_attempts WHERE username = ? AND window_started_at = ?')
    .bind(username, attempt.window_started_at).run();
}

export function setFirstAccountPassword(db, { username, passwordHash, sidHash, deviceHash, time }) {
  return db.prepare(`
    INSERT INTO account_passwords (username, password_hash)
    SELECT ?1, ?2
    WHERE NOT EXISTS (SELECT 1 FROM retired_names WHERE username = ?1)
      AND (
        EXISTS (SELECT 1 FROM sessions WHERE sid_hash = ?3 AND username = ?1 AND expires_at > ?4)
        OR (?5 IS NOT NULL AND COALESCE(
          (SELECT signup_client_hash = ?5 FROM user_accounts WHERE username = ?1 AND signup_client_hash IS NOT NULL),
          EXISTS (SELECT 1 FROM account_devices WHERE username = ?1 AND client_hash = ?5)
        ))
      )
    ON CONFLICT(username) DO NOTHING
    RETURNING username
  `).bind(username, passwordHash, sidHash, time, deviceHash).first();
}
