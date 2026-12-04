import type { NodeConfig } from '../types/workflow';

/**
 * Terapkan konfigurasi auth node ke header request.
 * Dipakai bersama oleh executor server dan Quick Test di browser agar
 * perilaku pengujian sama dengan eksekusi sebenarnya.
 */
export function applyNodeAuthHeaders(
  headers: Record<string, string>,
  config: Pick<NodeConfig, 'authType' | 'authHeaderName' | 'authSecret'>,
): Record<string, string> {
  const result = { ...headers };
  const secret = config.authSecret?.trim();
  if (!secret || !config.authType || config.authType === 'none') return result;

  if (config.authType === 'bearer') {
    const headerName = config.authHeaderName?.trim() || 'Authorization';
    result[headerName] = `Bearer ${secret}`;
  } else if (config.authType === 'api_key') {
    const headerName = config.authHeaderName?.trim() || 'X-API-Key';
    result[headerName] = secret;
  }
  return result;
}

export function hasRequiredAuthSecret(
  config: Pick<NodeConfig, 'authType' | 'authSecret'>,
): boolean {
  return !config.authType || config.authType === 'none' || Boolean(config.authSecret?.trim());
}
