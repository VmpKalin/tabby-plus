#!/usr/bin/env python3
"""Print the current TOTP code for the lab's totp host (RFC 6238, SHA-1, 30 s, 6 digits)."""
import base64, hashlib, hmac, struct, sys, time

secret = sys.argv[1] if len(sys.argv) > 1 else "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP"
key = base64.b32decode(secret)
digest = hmac.new(key, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1).digest()
offset = digest[-1] & 0x0F
print("%06d" % ((struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1000000))
