import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { addressesOverlap, canonicalAddress, classifyBindAddress, formatEndpoint, isValidHost, parseIPv6 } from '../src/model/address'

test('loopback addresses, IPv4 and IPv6', () => {
    for (const address of ['127.0.0.1', '127.0.0.53', '127.255.255.254', 'localhost', 'LOCALHOST', ' 127.0.0.1 ', '::1', '[::1]', '0:0:0:0:0:0:0:1', '::ffff:127.0.0.1', '::FFFF:7f00:1']) {
        assert.equal(classifyBindAddress(address), 'loopback', address)
    }
})

test('addresses that listen on every interface', () => {
    for (const address of ['0.0.0.0', '::', '[::]', '*', '0:0:0:0:0:0:0:0', '::ffff:0.0.0.0', '::0.0.0.0']) {
        assert.equal(classifyBindAddress(address), 'any', address)
    }
})

test('specific non-loopback addresses and host names are not loopback', () => {
    for (const address of ['192.168.1.10', '10.0.0.1', '128.0.0.1', '1.127.0.0', 'fe80::1', 'fe80::1%eth0', '2001:db8::1', '::2', '::ffff:10.0.0.1', 'my-laptop', 'localhost.evil.example', 'host.local']) {
        assert.equal(classifyBindAddress(address), 'other', address)
    }
})

test('garbage is invalid, never silently loopback', () => {
    for (const address of ['', '   ', '127.0.0', '127.1', '256.0.0.1', '1.2.3.4.5', ':::', '1::2::3', '12345::1', '::g', 'a b', 'host;rm', '127.0.0.1:80', '1:2:3:4:5:6:7:8:9', '::1.2.3', 'ho$t', '-x-']) {
        assert.equal(classifyBindAddress(address), 'invalid', address)
    }
})

test('IPv6 parsing', () => {
    assert.deepEqual(parseIPv6('::1'), [0, 0, 0, 0, 0, 0, 0, 1])
    assert.deepEqual(parseIPv6('2001:db8::8:800:200c:417a'), [0x2001, 0xdb8, 0, 0, 8, 0x800, 0x200c, 0x417a])
    assert.deepEqual(parseIPv6('1:2:3:4:5:6:7:8'), [1, 2, 3, 4, 5, 6, 7, 8])
    assert.deepEqual(parseIPv6('::ffff:1.2.3.4'), [0, 0, 0, 0, 0, 0xffff, 0x102, 0x304])
    assert.deepEqual(parseIPv6('1:2:3:4:5:6:1.2.3.4'), [1, 2, 3, 4, 5, 6, 0x102, 0x304])
    assert.equal(parseIPv6('1:2:3:4:5:6:7'), null)
    assert.equal(parseIPv6('1:2:3:4:5:6:7::8'), null)
    assert.equal(parseIPv6('1.2.3.4'), null)
})

test('canonical form and overlap', () => {
    assert.equal(canonicalAddress('LocalHost'), '127.0.0.1')
    assert.equal(canonicalAddress('[0:0:0:0:0:0:0:1]'), canonicalAddress('::1'))
    assert.ok(addressesOverlap('127.0.0.1', 'localhost'))
    assert.ok(addressesOverlap('0.0.0.0', '127.0.0.1'))
    assert.ok(addressesOverlap('::', '192.168.1.2'))
    assert.ok(addressesOverlap('::1', '[0::1]'))
    assert.ok(!addressesOverlap('127.0.0.1', '127.0.0.2'))
    assert.ok(!addressesOverlap('127.0.0.1', '::1'))
    assert.ok(!addressesOverlap('127.0.0.1', 'nonsense!'))
})

test('endpoints and target hosts', () => {
    assert.equal(formatEndpoint('localhost', 15432), 'localhost:15432')
    assert.equal(formatEndpoint('::1', 80), '[::1]:80')
    assert.equal(formatEndpoint('[::1]', 80), '[::1]:80')
    for (const host of ['db.internal', 'db', '10.0.0.5', '::1', '[2001:db8::1]', 'a_b.example.']) {
        assert.ok(isValidHost(host), host)
    }
    for (const host of ['', 'a b', 'db;ls', 'db:5432', '$(x)', 'a/b', '-db', 'x'.repeat(300)]) {
        assert.ok(!isValidHost(host), host)
    }
})
