import { expect, test } from 'vitest';
import { hashes } from '../../src/runtime/nodejs/hashes';

test("a second digest: a hash's throws, an HMAC's is empty", () => {
  const hash = hashes.createHash('sha256');
  hash.digest();
  expect(() => hash.digest()).toThrow(
    expect.objectContaining({ code: 'ERR_CRYPTO_HASH_FINALIZED' }),
  );
  const hmac = hashes.createHmac('sha256', 'k');
  hmac.digest();
  expect(hmac.digest('hex')).toBe('');
  expect(() => hmac.update('x')).toThrow(
    expect.objectContaining({ code: 'ERR_CRYPTO_HASH_FINALIZED' }),
  );
});
