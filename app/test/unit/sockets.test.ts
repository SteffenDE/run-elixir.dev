import { describe, expect, test } from 'vitest';
import { NXDOMAIN, failure, questionName } from '@/runtime/dns';
import { addressBytes, addressText, answers, query } from '@/runtime/wasi/sockets';

describe("WASI programs' sockets", () => {
  test('addresses as text and bytes, both ways', () => {
    expect(addressBytes('10.0.0.7')).toEqual({
      family: 4,
      bytes: Uint8Array.from([10, 0, 0, 7, ...Array(12).fill(0)]),
    });
    const v6 = addressBytes('2001:db8::1')!;
    expect(v6.family).toBe(6);
    expect(addressText(6, v6.bytes)).toBe('2001:db8:0:0:0:0:0:1');
    expect(addressBytes('::1')).toEqual({
      family: 6,
      bytes: Uint8Array.from([...Array(15).fill(0), 1]),
    });
    expect(addressBytes('300.1.1.1')).toBeNull();
    expect(addressBytes('example.com')).toBeNull();
  });

  test('a query names its question, and an answer gives its A and AAAA records', () => {
    const asked = query(0x1234, 'example.com', 1);
    expect(questionName(asked)).toBe('example.com');
    expect([asked[0], asked[1]]).toEqual([0x12, 0x34]);
    // The query's id and question, an answer each of A and AAAA, the names
    // pointers to the question's (0xc00c).
    const header = [0x12, 0x34, 0x81, 0x80, 0, 1, 0, 2, 0, 0, 0, 0];
    const question = [...asked.subarray(12)];
    const a = [0xc0, 0x0c, 0, 1, 0, 1, 0, 0, 0, 60, 0, 4, 93, 184, 216, 34];
    const aaaa = [
      0xc0,
      0x0c,
      0,
      28,
      0,
      1,
      0,
      0,
      0,
      60,
      0,
      16,
      0x26,
      0x06,
      0x28,
      0,
      ...Array(11).fill(0),
      1,
    ];
    const found = answers(Uint8Array.from([...header, ...question, ...a, ...aaaa]));
    expect(found.map((at) => at.address)).toEqual(['93.184.216.34', '2606:2800:0:0:0:0:0:1']);
    // No such name: none.
    expect(answers(failure(asked, NXDOMAIN))).toEqual([]);
  });
});
