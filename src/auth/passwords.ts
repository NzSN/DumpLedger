import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from "node:crypto";

function scryptDerive(
  password: string,
  salt: Buffer,
  keylen: number,
  options?: ScryptOptions,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const finish = (error: Error | null, derivedKey?: Buffer): void => {
      if (error !== null || derivedKey === undefined) reject(error ?? new Error("scrypt failed"));
      else resolve(derivedKey);
    };
    if (options === undefined) scryptCallback(password, salt, keylen, finish);
    else scryptCallback(password, salt, keylen, options, finish);
  });
}

/** Current new-password cost. Legacy hashes stay valid below this cost. */
export const SCRYPT_V2_N = 32_768;
export const SCRYPT_V2_R = 8;
export const SCRYPT_V2_P = 1;
export const SCRYPT_V2_KEYLEN = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

export const MIN_NEW_PASSWORD_LENGTH = 12;
export const MIN_LEGACY_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 1024;

/**
 * Fixed dummy verifier for unknown usernames. The password is not a credential;
 * the parameters match the current policy so the unknown-user path is not a
 * fast existence oracle.
 */
export const DUMMY_PASSWORD_HASH =
  "scrypt-v2$N=32768$r=8$p=1$ZHVtcGxlZGdlci1kdW1teS1zYWx0IQ$YbR76jXjXd7-pajwYi5wbgLwfdsMhh1ua13Vw0MXM4M";

const LEGACY_PATTERN = /^scrypt\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;
const V2_PATTERN = /^scrypt-v2\$N=(\d+)\$r=(\d+)\$p=(\d+)\$([A-Za-z0-9_-]+)\$([A-Za-z0-9_-]+)$/;

export function isSupportedPasswordHash(encoded: string): boolean {
  return LEGACY_PATTERN.test(encoded) || V2_PATTERN.test(encoded);
}

function equalDigest(left: Buffer, right: Buffer): boolean {
  return left.byteLength === right.byteLength && timingSafeEqual(left, right);
}

/** Existing operator-hash generator. Accepts the historical 8-character minimum. */
export async function hashOperatorPassword(password: string): Promise<string> {
  if (password.length < MIN_LEGACY_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    throw new Error("operator password must contain at least 8 characters");
  }
  const salt = randomBytes(16);
  const derived = await scryptDerive(password, salt, 32);
  return `scrypt$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export function validateNewPassword(password: string): boolean {
  return password.length >= MIN_NEW_PASSWORD_LENGTH
    && password.length <= MAX_PASSWORD_LENGTH
    && !/[\u0000-\u001f\u007f]/.test(password);
}

export async function hashNewPassword(password: string): Promise<string> {
  if (!validateNewPassword(password)) throw new Error("password does not meet policy");
  const salt = randomBytes(16);
  const derived = await scryptDerive(password, salt, SCRYPT_V2_KEYLEN, {
    N: SCRYPT_V2_N, r: SCRYPT_V2_R, p: SCRYPT_V2_P, maxmem: SCRYPT_MAXMEM,
  });
  return `scrypt-v2$N=${SCRYPT_V2_N}$r=${SCRYPT_V2_R}$p=${SCRYPT_V2_P}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

export async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  if (password.length === 0 || password.length > MAX_PASSWORD_LENGTH) return false;
  const legacy = LEGACY_PATTERN.exec(encoded);
  if (legacy !== null) {
    try {
      const expected = Buffer.from(legacy[2]!, "base64url");
      if (expected.byteLength < 16 || expected.byteLength > 64) return false;
      const salt = Buffer.from(legacy[1]!, "base64url");
      if (salt.byteLength < 8 || salt.toString("base64url") !== legacy[1]) return false;
      const actual = await scryptDerive(password, salt, expected.byteLength);
      return equalDigest(actual, expected);
    } catch {
      return false;
    }
  }
  const versioned = V2_PATTERN.exec(encoded);
  if (versioned === null) return false;
  const n = Number(versioned[1]);
  const r = Number(versioned[2]);
  const p = Number(versioned[3]);
  if (![16_384, 32_768, 65_536].includes(n) || r !== 8 || p !== 1) return false;
  try {
    const salt = Buffer.from(versioned[4]!, "base64url");
    const expected = Buffer.from(versioned[5]!, "base64url");
    if (salt.byteLength < 8 || salt.toString("base64url") !== versioned[4]) return false;
    if (expected.byteLength !== SCRYPT_V2_KEYLEN || expected.toString("base64url") !== versioned[5]) return false;
    const actual = await scryptDerive(password, salt, expected.byteLength, { N: n, r, p, maxmem: SCRYPT_MAXMEM });
    return equalDigest(actual, expected);
  } catch {
    return false;
  }
}

/** True when a verified hash should be rewritten at the current parameters. */
export function passwordHashNeedsRehash(encoded: string): boolean {
  if (LEGACY_PATTERN.test(encoded)) return true;
  const versioned = V2_PATTERN.exec(encoded);
  if (versioned === null) return false;
  return Number(versioned[1]) < SCRYPT_V2_N || Number(versioned[2]) !== SCRYPT_V2_R || Number(versioned[3]) !== SCRYPT_V2_P;
}
