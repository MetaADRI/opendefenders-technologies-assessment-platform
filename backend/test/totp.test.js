import test from 'node:test';
import assert from 'node:assert/strict';
import { totpCode, verifyTotpCode } from '../src/lib/totp.js';

const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
const VECTORS = [
  [59, '287082'],
  [1111111109, '081804'],
  [1111111111, '050471'],
  [1234567890, '005924'],
  [2000000000, '279037'],
  [20000000000, '353130'],
];

test('TOTP codes match RFC 6238 SHA-1 vectors', () => {
  for (const [time, expected] of VECTORS) {
    assert.equal(totpCode(SECRET, Math.floor(time / 30)), expected);
  }
});

test('TOTP verification accepts the current code once', () => {
  const counter = Math.floor(Date.now() / 30_000);
  const code = totpCode(SECRET, counter);
  assert.equal(verifyTotpCode(code, SECRET, counter - 2), counter);
  assert.equal(verifyTotpCode(code, SECRET, counter), null);
});
