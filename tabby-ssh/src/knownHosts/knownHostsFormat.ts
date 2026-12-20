// OpenSSH known_hosts parsing, matching and editing.
//
// Pure module: Node `crypto` only, no Angular / tabby imports, no file access, so that the trust
// decision can be unit-tested (tabby-ssh/test/knownHosts.test.ts) in isolation.
//
// File contents are handled as "binary strings" (one char per byte, i.e. read and written as latin1)
// so that editing a file never changes a byte of the lines that are kept.
import * as crypto from 'crypto'

export type KnownHostsMarker = 'revoked'|'cert-authority'

export interface KnownHostsLine {
    /** 1-based, as OpenSSH prints it */
    lineNumber: number
    /** offsets of the line in the text; `end` includes the line terminator */
    start: number
    end: number
    /** line content without its terminator */
    raw: string
    kind: 'entry'|'comment'|'blank'|'invalid'
    marker: KnownHostsMarker|null
    /** the hosts field as written (pattern list or `|1|salt|hash`) */
    hostField: string
    hashed: { salt: Buffer, hash: Buffer }|null
    /** lowercased patterns; empty for hashed entries */
    patterns: string[]
    keyType: string
    keyBase64: string
    keyBlob: Buffer
    comment: string
}

export interface KnownHostsSource {
    /** path shown to the user */
    file: string
    lines: KnownHostsLine[]
}

/** Host key remembered by upstream Tabby in config.yaml (`ssh.knownHosts`) */
export interface LegacyKnownHost {
    host: string
    port: number
    type: string
    /** padded base64 of SHA-256 over the key blob */
    digest: string
}

export interface KnownHostEntryRef {
    /** file path, or null for an entry of the legacy config store */
    file: string|null
    lineNumber: number
    keyType: string
    /** `SHA256:...`, same as `ssh-keygen -lf` */
    fingerprint: string
    hostField: string
}

export type HostKeyStatus =
    /** this exact key is listed for the host */
    'match'
    /** nothing is known about the host */
    |'unknown'
    /** the host is known with keys of other types only */
    |'new-key-type'
    /** the host is known with a different key of the same type */
    |'changed'
    /** the key is listed as @revoked */
    |'revoked'

export interface HostKeyCheckResult {
    status: HostKeyStatus
    keyType: string
    fingerprint: string
    /** entry that matched (status `match`) */
    matched: KnownHostEntryRef|null
    /** entries that contradict the key (`changed`) or revoke it (`revoked`) */
    offending: KnownHostEntryRef[]
    /** entries of other key types for the same host (`new-key-type`, also filled for `changed`) */
    otherTypes: KnownHostEntryRef[]
}

const DEFAULT_PORT = 22

/** `SHA256:<unpadded base64>` exactly as OpenSSH prints it */
export function fingerprintSHA256 (keyBlob: Uint8Array): string {
    return 'SHA256:' + crypto.createHash('sha256').update(keyBlob).digest('base64').replace(/=+$/, '')
}

/** Converts a fingerprint stored by upstream Tabby (padded base64) to the OpenSSH form */
export function legacyDigestToFingerprint (digest: string): string {
    return 'SHA256:' + digest.replace(/=+$/, '')
}

/** Reads the key type name embedded in an SSH public key blob, or null if it is not a key blob */
export function keyTypeFromBlob (blob: Uint8Array): string|null {
    if (blob.length < 5) {
        return null
    }
    const buffer = Buffer.from(blob.buffer, blob.byteOffset, blob.length)
    const length = buffer.readUInt32BE(0)
    if (length === 0 || length > 64 || 4 + length >= buffer.length) {
        return null
    }
    const name = buffer.subarray(4, 4 + length).toString('latin1')
    return /^[\x21-\x7e]+$/.test(name) ? name : null
}

/** The name a host is listed under: `host` on port 22, `[host]:port` otherwise */
export function knownHostsHostToken (host: string, port: number): string {
    // A file is handled as bytes, so a non-ASCII host name has to be compared in the same form
    const name = Buffer.from(host.trim().toLowerCase(), 'utf8').toString('latin1')
    return port === DEFAULT_PORT ? name : `[${name}]:${port}`
}

function decodeBase64Strict (value: string): Buffer|null {
    if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
        return null
    }
    const decoded = Buffer.from(value, 'base64')
    return decoded.length ? decoded : null
}

function parseLine (raw: string): Pick<KnownHostsLine, 'kind'|'marker'|'hostField'|'hashed'|'patterns'|'keyType'|'keyBase64'|'keyBlob'|'comment'> {
    const empty = { marker: null, hostField: '', hashed: null, patterns: [], keyType: '', keyBase64: '', keyBlob: Buffer.alloc(0), comment: '' }
    const trimmed = raw.replace(/^[ \t]+/, '')
    if (!trimmed.trim()) {
        return { ...empty, kind: 'blank' }
    }
    if (trimmed.startsWith('#')) {
        return { ...empty, kind: 'comment' }
    }
    const invalid = { ...empty, kind: 'invalid' as const }

    const fields = trimmed.split(/[ \t]+/)
    let marker: KnownHostsMarker|null = null
    if (fields[0].startsWith('@')) {
        if (fields[0] === '@revoked') {
            marker = 'revoked'
        } else if (fields[0] === '@cert-authority') {
            marker = 'cert-authority'
        } else {
            return invalid
        }
        fields.shift()
    }
    if (fields.length < 3) {
        return invalid
    }
    const [hostField, keyType, keyBase64] = fields
    const keyBlob = decodeBase64Strict(keyBase64)
    // The type named on the line must be the type of the key itself, otherwise a line could
    // claim "no ssh-ed25519 key here" for a blob that is one. This also rejects SSH1 lines.
    if (!keyBlob || keyTypeFromBlob(keyBlob) !== keyType) {
        return invalid
    }

    let hashed: KnownHostsLine['hashed'] = null
    let patterns: string[] = []
    if (hostField.startsWith('|')) {
        const parts = hostField.split('|')
        // "|1|salt|hash": HMAC-SHA1, the only scheme OpenSSH defines
        if (parts.length !== 4 || parts[1] !== '1') {
            return invalid
        }
        const salt = decodeBase64Strict(parts[2])
        const hash = decodeBase64Strict(parts[3])
        if (!salt || hash?.length !== 20) {
            return invalid
        }
        hashed = { salt, hash }
    } else {
        patterns = hostField.split(',').filter(x => x).map(x => x.toLowerCase())
        if (!patterns.length) {
            return invalid
        }
    }
    return {
        kind: 'entry',
        marker,
        hostField,
        hashed,
        patterns,
        keyType,
        keyBase64,
        keyBlob,
        comment: fields.slice(3).join(' '),
    }
}

/** Splits a known_hosts file into lines. Never throws: anything unparseable becomes an `invalid` line. */
export function parseKnownHosts (text: string): KnownHostsLine[] {
    const lines: KnownHostsLine[] = []
    let offset = 0
    let lineNumber = 1
    while (offset < text.length) {
        let newline = text.indexOf('\n', offset)
        const end = newline === -1 ? text.length : newline + 1
        if (newline === -1) {
            newline = text.length
        }
        let raw = text.slice(offset, newline)
        if (raw.endsWith('\r')) {
            raw = raw.slice(0, -1)
        }
        lines.push({ lineNumber, start: offset, end, raw, ...parseLine(raw) })
        offset = end
        lineNumber++
    }
    return lines
}

/** Wildcard match with `*` (any run) and `?` (exactly one character); linear backtracking, no regex */
export function matchWildcard (pattern: string, text: string): boolean {
    let p = 0
    let t = 0
    let starP = -1
    let starT = 0
    while (t < text.length) {
        if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
            p++
            t++
        } else if (p < pattern.length && pattern[p] === '*') {
            starP = p++
            starT = t
        } else if (starP !== -1) {
            p = starP + 1
            t = ++starT
        } else {
            return false
        }
    }
    while (p < pattern.length && pattern[p] === '*') {
        p++
    }
    return p === pattern.length
}

/** OpenSSH pattern-list semantics: a matching negated pattern vetoes the whole list */
export function matchPatternList (patterns: string[], text: string): boolean {
    let matched = false
    for (const pattern of patterns) {
        if (pattern.startsWith('!')) {
            if (matchWildcard(pattern.slice(1), text)) {
                return false
            }
        } else if (matchWildcard(pattern, text)) {
            matched = true
        }
    }
    return matched
}

export function hashHostToken (token: string, salt: Buffer): Buffer {
    return crypto.createHmac('sha1', salt).update(token, 'latin1').digest()
}

/** Whether a line applies to the host token (see {@link knownHostsHostToken}) */
export function lineMatchesHostToken (line: KnownHostsLine, token: string): boolean {
    if (line.kind !== 'entry') {
        return false
    }
    if (line.hashed) {
        const candidate = hashHostToken(token, line.hashed.salt)
        return candidate.length === line.hashed.hash.length && crypto.timingSafeEqual(candidate, line.hashed.hash)
    }
    return matchPatternList(line.patterns, token)
}

function sameKey (a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && crypto.timingSafeEqual(a, b)
}

function refForLine (file: string, line: KnownHostsLine): KnownHostEntryRef {
    return {
        file,
        lineNumber: line.lineNumber,
        keyType: line.keyType,
        fingerprint: fingerprintSHA256(line.keyBlob),
        hostField: line.hostField,
    }
}

/**
 * Decides whether `keyBlob` is the key on record for host:port.
 *
 * Files are authoritative and are evaluated first, in the order given. The legacy config store is
 * consulted only if the files say nothing about this key type for the host - a stale legacy entry
 * can therefore never override the file, in either direction.
 */
export function checkHostKey (
    sources: KnownHostsSource[],
    legacy: LegacyKnownHost[],
    host: string,
    port: number,
    keyBlob: Uint8Array,
): HostKeyCheckResult {
    const keyType = keyTypeFromBlob(keyBlob) ?? ''
    const result: HostKeyCheckResult = {
        status: 'unknown',
        keyType,
        fingerprint: fingerprintSHA256(keyBlob),
        matched: null,
        offending: [],
        otherTypes: [],
    }
    const token = knownHostsHostToken(host, port)
    const plainToken = knownHostsHostToken(host, DEFAULT_PORT)
    const hostGiven = !!host.trim()

    const sameType: KnownHostEntryRef[] = []
    let matched: KnownHostEntryRef|null = null
    let matchedWithoutPort: KnownHostEntryRef|null = null

    for (const source of hostGiven ? sources : []) {
        for (const line of source.lines) {
            // @cert-authority lines say nothing about plain host keys
            if (line.kind !== 'entry' || line.marker === 'cert-authority') {
                continue
            }
            const forToken = lineMatchesHostToken(line, token)
            const forPlainHost = token === plainToken ? forToken : lineMatchesHostToken(line, plainToken)
            if (line.marker === 'revoked') {
                // A revocation listed for the bare host name covers every port of that host
                if ((forToken || forPlainHost) && sameKey(line.keyBlob, keyBlob)) {
                    result.offending.push(refForLine(source.file, line))
                }
                continue
            }
            if (forToken) {
                if (sameKey(line.keyBlob, keyBlob)) {
                    matched ??= refForLine(source.file, line)
                } else if (line.keyType === keyType) {
                    sameType.push(refForLine(source.file, line))
                } else {
                    result.otherTypes.push(refForLine(source.file, line))
                }
            } else if (forPlainHost && sameKey(line.keyBlob, keyBlob)) {
                matchedWithoutPort ??= refForLine(source.file, line)
            }
        }
    }

    if (result.offending.length) {
        result.status = 'revoked'
        return result
    }
    if (matched) {
        result.status = 'match'
        result.matched = matched
        return result
    }
    if (sameType.length) {
        result.status = 'changed'
        result.offending = sameType
        return result
    }

    const legacyDigest = crypto.createHash('sha256').update(keyBlob).digest('base64')
    const legacyForHost = hostGiven ? legacy.filter(x => x.host === host && x.port === port) : []
    const legacyRef = (entry: LegacyKnownHost): KnownHostEntryRef => ({
        file: null,
        lineNumber: 0,
        keyType: entry.type,
        fingerprint: legacyDigestToFingerprint(entry.digest),
        hostField: knownHostsHostToken(entry.host, entry.port),
    })
    const legacySameType = legacyForHost.filter(x => x.type === keyType)
    const legacyMatch = legacySameType.find(x => x.digest === legacyDigest)
    if (legacyMatch) {
        result.status = 'match'
        result.matched = legacyRef(legacyMatch)
        return result
    }
    if (legacySameType.length) {
        result.status = 'changed'
        result.offending = legacySameType.map(legacyRef)
        return result
    }
    result.otherTypes.push(...legacyForHost.map(legacyRef))

    if (result.otherTypes.length) {
        result.status = 'new-key-type'
        return result
    }
    // Like OpenSSH: on a non-default port, a key listed under the bare host name is accepted
    // if nothing at all is recorded for [host]:port
    if (matchedWithoutPort) {
        result.status = 'match'
        result.matched = matchedWithoutPort
        return result
    }
    return result
}

/**
 * Key types on record for host:port (file entries first, then the legacy store), without
 * duplicates. Revoked keys and certificate authorities are not host keys on record.
 *
 * As in {@link checkHostKey}, entries for the bare host name count on a non-default port only
 * when nothing is recorded for `[host]:port`.
 */
export function knownHostKeyTypes (sources: KnownHostsSource[], legacy: LegacyKnownHost[], host: string, port: number): string[] {
    if (!host.trim()) {
        return []
    }
    const token = knownHostsHostToken(host, port)
    const plainToken = knownHostsHostToken(host, DEFAULT_PORT)
    const forToken: string[] = []
    const forPlainHost: string[] = []
    for (const source of sources) {
        for (const line of source.lines) {
            if (line.kind !== 'entry' || line.marker !== null) {
                continue
            }
            if (lineMatchesHostToken(line, token)) {
                forToken.push(line.keyType)
            } else if (token !== plainToken && lineMatchesHostToken(line, plainToken)) {
                forPlainHost.push(line.keyType)
            }
        }
    }
    forToken.push(...legacy.filter(x => x.host === host && x.port === port).map(x => x.type))
    return [...new Set(forToken.length ? forToken : forPlainHost)]
}

/** An RSA key (`ssh-rsa` in known_hosts) is negotiated under any of these host key algorithm names */
const RSA_HOST_KEY_ALGORITHMS = ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa']

/**
 * Puts the host key algorithms of the key types already on record for a host in front, keeping
 * the relative order otherwise; nothing is added or removed.
 *
 * This is what OpenSSH does: a server that has the pinned key then proves that key, even if it
 * (or someone in the middle) also offers a key of a type that was never pinned and would only
 * get the milder "new key type" question.
 */
export function preferKnownHostKeyAlgorithms (algorithms: readonly string[], knownKeyTypes: readonly string[]): string[] {
    const known = new Set<string>()
    for (const keyType of knownKeyTypes) {
        for (const algorithm of RSA_HOST_KEY_ALGORITHMS.includes(keyType) ? RSA_HOST_KEY_ALGORITHMS : [keyType]) {
            known.add(algorithm)
        }
    }
    return [...algorithms.filter(x => known.has(x)), ...algorithms.filter(x => !known.has(x))]
}

/** Thrown instead of recording a key for a host that is on record with another key, or whose key is revoked */
export class HostKeyConflictError extends Error {
    constructor () {
        super('A different key is already recorded for this host')
        this.name = 'HostKeyConflictError'
    }
}

/** Builds a known_hosts line (without terminator) for a key accepted by the user */
export function formatKnownHostsLine (host: string, port: number, keyBlob: Uint8Array, options?: { hash?: boolean, salt?: Buffer }): string {
    const keyType = keyTypeFromBlob(keyBlob)
    const token = knownHostsHostToken(host, port)
    if (!keyType || !host.trim() || /[\s,*?!|#@]/.test(token)) {
        throw new Error('Cannot store a host key for this host name')
    }
    let hostField = token
    if (options?.hash) {
        const salt = options.salt ?? crypto.randomBytes(20)
        hostField = `|1|${salt.toString('base64')}|${hashHostToken(token, salt).toString('base64')}`
    }
    return `${hostField} ${keyType} ${Buffer.from(keyBlob).toString('base64')}`
}

/** Line terminator used by an existing file (`\n` for a new one, as OpenSSH writes on every OS) */
export function detectLineEnding (text: string): string {
    return text.includes('\r\n') ? '\r\n' : '\n'
}

/** The bytes to append to `existing` so that `line` becomes its last line. Never touches existing content. */
export function textToAppend (existing: string, line: string): string {
    const eol = detectLineEnding(existing)
    const separator = existing.length && !existing.endsWith('\n') ? eol : ''
    return separator + line + eol
}

/** Returns the file without the given lines; every other byte is kept as it is */
export function removeLines (text: string, lineNumbers: number[]): string {
    const drop = new Set(lineNumbers)
    let out = ''
    for (const line of parseKnownHosts(text)) {
        if (!drop.has(line.lineNumber)) {
            out += text.slice(line.start, line.end)
        }
    }
    return out
}
