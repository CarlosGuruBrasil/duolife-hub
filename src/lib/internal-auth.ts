import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';

export function isInternalAuthorized(request: NextRequest | Request): boolean {
  const expected = (process.env.WORKSYSTEM_API_TOKEN || process.env.POLICY_LOOKUP_TOKEN || '').trim();
  if (!expected) return false;
  const header = request.headers.get('authorization') ?? '';
  const received = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const expectedBytes = Buffer.from(expected);
  const receivedBytes = Buffer.from(received);
  return expectedBytes.length === receivedBytes.length && timingSafeEqual(expectedBytes, receivedBytes);
}
