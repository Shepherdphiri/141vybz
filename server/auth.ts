import crypto from 'crypto';
import type { Request, Response, NextFunction } from 'express';
import { store } from './store.ts';

const TOKEN_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours

function getSessionSecret(): string {
  const envSecret = (process.env.SESSION_SECRET || '').trim();
  if (envSecret.length > 0) {
    return envSecret;
  }
  if (!store.state.adminAuth.sessionSecret) {
    store.state.adminAuth.sessionSecret = crypto.randomBytes(32).toString('hex');
    store.saveImmediate();
  }
  return store.state.adminAuth.sessionSecret;
}

interface TokenPayload {
  role: 'admin';
  iat: number;
  exp: number;
  jti: string;
}

const revokedTokens = new Set<string>();

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE || '').trim();
}

export function isEnvPasscodeConfigured(): boolean {
  return getEnvPasscode().length > 0;
}

export function needsAdminSetup(): boolean {
  if (isEnvPasscodeConfigured()) {
    return false;
  }
  return !store.state.adminAuth.passwordHash || !store.state.adminAuth.salt;
}

export function hashPasscode(passcode: string, salt?: string): { hash: string; salt: string } {
  const actualSalt = salt || crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, actualSalt, 64).toString('hex');
  return { hash: derived, salt: actualSalt };
}

export function verifyPasscode(passcode: string): boolean {
  const envCode = getEnvPasscode();
  if (envCode.length > 0) {
    const a = Buffer.from(passcode, 'utf8');
    const b = Buffer.from(envCode, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  }

  const { passwordHash, salt } = store.state.adminAuth;
  if (!passwordHash || !salt) {
    return false;
  }
  const { hash } = hashPasscode(passcode, salt);
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(passwordHash, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function claimAdminPasscode(passcode: string): boolean {
  if (!needsAdminSetup()) {
    return false;
  }
  const { hash, salt } = hashPasscode(passcode);
  store.state.adminAuth = {
    passwordHash: hash,
    salt,
    claimedAt: Date.now(),
  };
  store.saveImmediate();
  return true;
}

export function signAdminToken(): string {
  const now = Date.now();
  const payload: TokenPayload = {
    role: 'admin',
    iat: now,
    exp: now + TOKEN_TTL_MS,
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAdminToken(token: string | undefined | null): TokenPayload | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sig] = parts;
  const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(encoded).digest('base64url');
  const sigBuf = Buffer.from(sig, 'utf8');
  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as TokenPayload;
    if (payload.role !== 'admin' || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    if (revokedTokens.has(payload.jti)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function revokeAdminToken(token: string | undefined | null): void {
  const payload = verifyAdminToken(token);
  if (payload) {
    revokedTokens.add(payload.jti);
  }
}

export function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  return auth.slice(7).trim();
}

export function requireAdminAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  const payload = verifyAdminToken(token);
  if (!payload) {
    res.status(401).json({ error: 'Admin authentication required.' });
    return;
  }
  next();
}
