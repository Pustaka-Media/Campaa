/**
 * Verifikasi Firebase ID token untuk mengikat scope API ke identitas akun.
 * Menggunakan JWKS resmi Google + validasi issuer/audience/expiry via jose.
 */
import fs from 'node:fs';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

interface FirebaseAppletConfig {
  projectId: string;
}

const config = JSON.parse(
  fs.readFileSync(new URL('../firebase-applet-config.json', import.meta.url), 'utf8'),
) as FirebaseAppletConfig;

export interface VerifiedFirebaseIdentity {
  uid: string;
  email: string | null;
}

export interface FirebaseVerifierOptions {
  projectId?: string;
  jwksUrl?: string;
}

const DEFAULT_JWKS_URL =
  'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';

/** Factory memudahkan pengujian dengan JWKS lokal. */
export function createFirebaseTokenVerifier(options: FirebaseVerifierOptions = {}) {
  const projectId = options.projectId || process.env.FIREBASE_PROJECT_ID || config.projectId;
  const jwksUrl = options.jwksUrl || process.env.FIREBASE_JWKS_URL || DEFAULT_JWKS_URL;
  const jwks: JWTVerifyGetKey = createRemoteJWKSet(new URL(jwksUrl));

  return async function verifyFirebaseIdToken(idToken: string): Promise<VerifiedFirebaseIdentity> {
    if (!idToken || idToken.length > 20_000) {
      throw new Error('Firebase ID token tidak valid.');
    }
    const { payload } = await jwtVerify(idToken, jwks, {
      issuer: `https://securetoken.google.com/${projectId}`,
      audience: projectId,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'auth_time', 'sub'],
    });
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.iat !== 'number' || payload.iat > now ||
        typeof payload.auth_time !== 'number' || payload.auth_time > now) {
      throw new Error('Waktu token Firebase tidak valid.');
    }
    if (typeof payload.sub !== 'string' || payload.sub.length === 0 || payload.sub.length > 128) {
      throw new Error('Subject token Firebase tidak valid.');
    }
    return {
      uid: payload.sub,
      email: typeof payload.email === 'string' ? payload.email : null,
    };
  };
}

export const verifyFirebaseIdToken = createFirebaseTokenVerifier();
