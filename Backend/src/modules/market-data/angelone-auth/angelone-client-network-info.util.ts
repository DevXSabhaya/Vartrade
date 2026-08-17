import { networkInterfaces } from 'node:os';

/**
 * Angel One's `loginByPassword` REST call requires `X-ClientLocalIP`/
 * `X-ClientPublicIP`/`X-MACAddress` headers. Rather than invent arbitrary
 * placeholder values, this mirrors Angel One's own official
 * `smartapi-python` `SmartConnect` client's documented fallback behavior
 * exactly (verified against its source):
 *  - Local IP: the first non-internal IPv4 address on the host, falling
 *    back to `127.0.0.1` (the SDK's own hardcoded fallback) if none is
 *    found.
 *  - MAC address: the first real MAC address reported by the OS (mirrors
 *    the SDK's `uuid.getnode()`), falling back to an all-zero address only
 *    if the host reports none.
 *  - Public IP: the SDK's own hardcoded fallback constant
 *    (`106.193.147.98`) — the official client uses this exact same value
 *    whenever it can't otherwise determine the caller's public IP, rather
 *    than making an extra outbound network call. No new environment
 *    variable or dependency is introduced to fetch a "real" public IP.
 */
const OFFICIAL_SDK_PUBLIC_IP_FALLBACK = '106.193.147.98';
const LOCAL_IP_FALLBACK = '127.0.0.1';
const MAC_ADDRESS_FALLBACK = '00:00:00:00:00:00';

export function getClientLocalIp(): string {
  const interfaces = networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        return entry.address;
      }
    }
  }
  return LOCAL_IP_FALLBACK;
}

export function getClientMacAddress(): string {
  const interfaces = networkInterfaces();
  for (const entries of Object.values(interfaces)) {
    for (const entry of entries ?? []) {
      if (entry.mac && entry.mac !== MAC_ADDRESS_FALLBACK) {
        return entry.mac;
      }
    }
  }
  return MAC_ADDRESS_FALLBACK;
}

export function getClientPublicIp(): string {
  return OFFICIAL_SDK_PUBLIC_IP_FALLBACK;
}
