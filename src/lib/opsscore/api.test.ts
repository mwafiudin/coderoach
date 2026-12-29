import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { clientIp, rateLimitIp, rateLimited } from './api';

const req = (headers: Record<string, string>) => ({ headers: new Headers(headers) });

describe('clientIp', () => {
  test('trusts the X-Real-IP the edge sets over anything in X-Forwarded-For', () => {
    assert.equal(clientIp(req({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '1.2.3.4, 203.0.113.7' })), '203.0.113.7');
  });

  test('never takes the first X-Forwarded-For entry, which the client can write', () => {
    assert.equal(clientIp(req({ 'x-forwarded-for': '1.2.3.4, 198.51.100.9' })), '198.51.100.9');
  });

  test('keeps the full IPv6 address, which Turnstile compares with the visitor', () => {
    assert.equal(clientIp(req({ 'x-real-ip': '2001:db8:1:2::1' })), '2001:db8:1:2::1');
  });

  test('falls back to "unknown"', () => {
    assert.equal(clientIp(req({})), 'unknown');
  });
});

describe('rateLimitIp', () => {
  const cases: [string, string][] = [
    ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
    ['2001:db8:1:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
    ['2001:0DB8:0001:0002:0:0:0:1', '2001:db8:1:2::/64'],
    ['2001:db8:1:3::1', '2001:db8:1:3::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['2001:db8:0:0:1::', '2001:db8:0:0::/64'],
    ['2001:0:0:1:5:6:7:8', '2001:0:0:1::/64'],
    ['::1', '0:0:0:0::/64'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['::FFFF:cb00:7107', '203.0.113.7'],
    ['203.0.113.7', '203.0.113.7'],
    ['unknown', 'unknown'],
    ['fe80::1%eth0', 'fe80::1%eth0'],
    ['a:b', 'a:b'],
  ];
  for (const [ip, key] of cases) test(`${ip} counts as ${key}`, () => assert.equal(rateLimitIp(ip), key));
});

describe('rateLimited', () => {
  test('rotating addresses inside one IPv6 /64 does not buy a fresh bucket', () => {
    const route = `test:${Math.random()}`;
    const from = (ip: string) => rateLimited(req({ 'x-real-ip': ip }), route, 2);
    assert.equal(from('2001:db8:5:6::1'), null);
    assert.equal(from('2001:db8:5:6::2'), null);
    assert.equal(from('2001:db8:5:6:a:b:c:d')?.status, 429);
    assert.equal(from('2001:db8:5:7::1'), null);
  });

  test('a forged X-Forwarded-For does not buy a fresh bucket', () => {
    const route = `test:${Math.random()}`;
    const from = (forged: string) => req({ 'x-real-ip': '203.0.113.50', 'x-forwarded-for': `${forged}, 203.0.113.50` });
    assert.equal(rateLimited(from('10.0.0.1'), route, 2), null);
    assert.equal(rateLimited(from('10.0.0.2'), route, 2), null);
    const blocked = rateLimited(from('10.0.0.3'), route, 2);
    assert.equal(blocked?.status, 429);
    assert.ok(Number(blocked?.headers.get('Retry-After')) > 0);
  });
});
