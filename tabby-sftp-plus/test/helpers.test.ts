import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { describeError, isConnectionLost } from '../src/errors.ts'
import { DRIVES_ROOT, breadcrumbs, invalidNameReason, joinPath, normalizeInput, parentPath, sanitizeName, shQuote, splitExtension } from '../src/paths.ts'
import { FileEntry, buildRows, filterEntries, formatMode, formatSize, modeToOctal, parseOctal, sortEntries } from '../src/listing.ts'
import { ListSelection } from '../src/selection.ts'
import { scrollTopToReveal, visibleRange } from '../src/virtualScroll.ts'
import { CAPABILITY_PROBE, offsetReadCommand, parseCapabilities, parseSha256, sha256Command } from '../src/transfer/commands.ts'

function entry (name: string, extra: Partial<FileEntry> = {}): FileEntry {
    return { name, path: `/d/${name}`, isDirectory: false, isSymlink: false, size: 0, modified: 0, mode: 0o644, ...extra }
}

describe('describeError', () => {
    const status = (code: string, message: string) =>
        new Error(`Status(Status { id: 37, status_code: ${code}, error_message: "${message}", language_tag: "" })`)

    it('maps russh SFTP status errors (as captured from OpenSSH)', () => {
        assert.equal(describeError(status('PermissionDenied', 'Permission denied')).kind, 'permission-denied')
        assert.equal(describeError(status('PermissionDenied', 'Permission denied')).message, 'Permission denied')
        assert.equal(describeError(status('NoSuchFile', 'No such file')).kind, 'not-found')
        assert.equal(describeError(status('OpUnsupported', 'Unsupported')).kind, 'unsupported')
        assert.equal(describeError(status('ConnectionLost', '')).kind, 'connection-lost')
    })

    it('explains the generic Failure status by operation', () => {
        const failure = status('Failure', 'Failure')
        assert.equal(describeError(failure).kind, 'failure')
        assert.match(describeError(failure, 'write').message, /disk may be full or a quota exceeded/)
        assert.match(describeError(failure, 'mkdir').message, /may already exist/)
        assert.match(describeError(failure, 'delete').message, /must be empty/)
        assert.equal(describeError(failure, 'read').message, 'The server reported a failure')
    })

    it('uses the server text of a Failure when it says more', () => {
        assert.equal(describeError(status('Failure', 'No space left on device')).kind, 'disk-full')
        assert.equal(describeError(status('Failure', 'Disk quota exceeded')).kind, 'quota')
        assert.equal(describeError(status('Failure', 'File already exists')).kind, 'already-exists')
        assert.equal(describeError(status('Failure', 'Directory not empty')).detail, 'Directory not empty')
    })

    it('recognises a lost connection in the forms russh reports it', () => {
        for (const text of [
            'Custom { kind: Other, error: UnexpectedBehavior("sender dropped") }',
            'UnexpectedBehavior("session closed")',
            'SendError',
            'Channel closed',
            'Disconnected',
        ]) {
            assert.equal(describeError(new Error(text)).kind, 'connection-lost', text)
            assert.equal(isConnectionLost(new Error(text)), true)
        }
        assert.equal(describeError(new Error('whatever')).message, 'whatever')
        assert.equal(describeError(new Error('whatever')).kind, 'unknown')
    })

    it('maps Node fs error codes', () => {
        const fsError = (code: string) => Object.assign(new Error(`${code}: something, open 'C:\\x'`), { code })
        assert.equal(describeError(fsError('EACCES')).kind, 'permission-denied')
        assert.equal(describeError(fsError('EPERM')).kind, 'permission-denied')
        assert.equal(describeError(fsError('ENOENT')).kind, 'not-found')
        assert.equal(describeError(fsError('ENOSPC')).message, 'No space left on the device')
        assert.equal(describeError(fsError('EDQUOT')).kind, 'quota')
        assert.equal(describeError(fsError('EBUSY')).kind, 'busy')
        assert.equal(describeError(fsError('ENOTEMPTY')).kind, 'not-empty')
        assert.equal(describeError(fsError('EEXIST')).kind, 'already-exists')
    })

    it('copes with things that are not errors', () => {
        assert.equal(describeError('Permission denied').kind, 'permission-denied')
        assert.equal(describeError(undefined).kind, 'unknown')
        assert.equal(describeError({ message: 'Transfer cancelled' }).kind, 'cancelled')
    })
})

describe('paths', () => {
    it('walks up Windows paths to the drive list', () => {
        assert.equal(parentPath('win32', 'C:\\Users\\me'), 'C:\\Users')
        assert.equal(parentPath('win32', 'C:\\Users'), 'C:\\')
        assert.equal(parentPath('win32', 'C:\\'), DRIVES_ROOT)
        assert.equal(parentPath('win32', DRIVES_ROOT), null)
        assert.equal(parentPath('win32', '\\\\nas\\share\\dir'), '\\\\nas\\share\\')
        assert.equal(parentPath('win32', '\\\\nas\\share\\'), DRIVES_ROOT)
    })

    it('walks up POSIX paths to the root', () => {
        assert.equal(parentPath('posix', '/home/me'), '/home')
        assert.equal(parentPath('posix', '/home'), '/')
        assert.equal(parentPath('posix', '/'), null)
    })

    it('joins names onto directories, including the drive list', () => {
        assert.equal(joinPath('win32', 'C:\\', 'Users'), 'C:\\Users')
        assert.equal(joinPath('win32', DRIVES_ROOT, 'D:\\'), 'D:\\')
        assert.equal(joinPath('posix', '/', 'etc'), '/etc')
        assert.equal(joinPath('posix', '/a', 'b c'), '/a/b c')
    })

    it('builds breadcrumbs', () => {
        assert.deepEqual(breadcrumbs('win32', 'C:\\Users\\me'), [
            { name: 'C:', path: 'C:\\' },
            { name: 'Users', path: 'C:\\Users' },
            { name: 'me', path: 'C:\\Users\\me' },
        ])
        assert.deepEqual(breadcrumbs('win32', DRIVES_ROOT), [])
        assert.deepEqual(breadcrumbs('posix', '/var/log'), [{ name: 'var', path: '/var' }, { name: 'log', path: '/var/log' }])
        assert.deepEqual(breadcrumbs('posix', '/'), [])
        assert.equal(breadcrumbs('win32', '\\\\nas\\share\\dir')[0].name, '\\\\nas\\share')
    })

    it('normalises typed Windows paths', () => {
        const home = 'C:\\Users\\me'
        assert.equal(normalizeInput('win32', 'd:', home, home), 'D:\\')
        assert.equal(normalizeInput('win32', 'c:/Users/me/../you', home, home), 'C:\\Users\\you')
        assert.equal(normalizeInput('win32', '~', 'D:\\', home), home)
        assert.equal(normalizeInput('win32', '~\\Desktop', 'D:\\', home), 'C:\\Users\\me\\Desktop')
        assert.equal(normalizeInput('win32', 'sub', 'D:\\data', home), 'D:\\data\\sub')
        assert.equal(normalizeInput('win32', '..', 'D:\\data\\x', home), 'D:\\data')
        assert.equal(normalizeInput('win32', '  ', 'D:\\data', home), 'D:\\data')
        assert.equal(normalizeInput('win32', '\\\\nas\\share\\x', home, home), '\\\\nas\\share\\x')
        assert.equal(normalizeInput('win32', 'sub', DRIVES_ROOT, home), DRIVES_ROOT)
    })

    it('normalises typed POSIX paths', () => {
        assert.equal(normalizeInput('posix', '~/x', '/tmp', '/home/me'), '/home/me/x')
        assert.equal(normalizeInput('posix', '../etc/', '/var', '/home/me'), '/etc')
        assert.equal(normalizeInput('posix', '/a//b/./c', '/', '/home/me'), '/a/b/c')
        assert.equal(normalizeInput('posix', 'C:\\x', '/var', '/home/me'), '/var/C:\\x', 'backslashes are ordinary characters remotely')
    })

    it('validates file names per platform', () => {
        assert.equal(invalidNameReason('posix', 'a:b*c'), null)
        assert.notEqual(invalidNameReason('posix', 'a/b'), null)
        assert.notEqual(invalidNameReason('posix', ''), null)
        assert.notEqual(invalidNameReason('posix', '..'), null)
        assert.notEqual(invalidNameReason('win32', 'a:b'), null)
        assert.notEqual(invalidNameReason('win32', 'name.'), null)
        assert.notEqual(invalidNameReason('win32', 'NUL.txt'), null)
        assert.equal(invalidNameReason('win32', 'normal name.txt'), null)
    })

    it('makes remote names usable on Windows', () => {
        assert.equal(sanitizeName('win32', 'a:b?.txt'), 'a_b_.txt')
        assert.equal(sanitizeName('win32', 'trailing. '), 'trailing')
        assert.equal(sanitizeName('win32', 'con'), '_con')
        assert.equal(sanitizeName('posix', 'a:b?.txt'), 'a:b?.txt')
    })

    it('quotes for a POSIX shell', () => {
        assert.equal(shQuote('/a b/c'), `'/a b/c'`)
        assert.equal(shQuote(`it's; rm -rf $HOME \`x\``), `'it'\\''s; rm -rf $HOME \`x\`'`)
        assert.equal(shQuote(''), `''`)
    })

    it('splits extensions', () => {
        assert.deepEqual(splitExtension('a.txt'), ['a', '.txt'])
        assert.deepEqual(splitExtension('a.tar.gz'), ['a', '.tar.gz'])
        assert.deepEqual(splitExtension('.bashrc'), ['.bashrc', ''])
        assert.deepEqual(splitExtension('Makefile'), ['Makefile', ''])
    })
})

describe('remote commands', () => {
    it('builds an offset read that cannot be broken by the file name', () => {
        assert.equal(offsetReadCommand('/home/a/big.bin', 0, 10), `tail -c +1 '/home/a/big.bin' | head -c 10`)
        assert.equal(offsetReadCommand(`/tmp/it's $(reboot).bin`, 1048576, 4096), `tail -c +1048577 '/tmp/it'\\''s $(reboot).bin' | head -c 4096`)
        assert.equal(offsetReadCommand('-rf', 5, 1), `tail -c +6 './-rf' | head -c 1`)
        assert.throws(() => offsetReadCommand('/x', -1, 1))
        assert.throws(() => offsetReadCommand('/x', 0.5, 1))
        assert.equal(sha256Command('/a b'), `sha256sum '/a b'`)
    })

    it('reads the capability probe output', () => {
        assert.match(CAPABILITY_PROBE, /command -v tail/)
        assert.deepEqual(parseCapabilities('tabby-offset-ok\ntabby-sha256-ok\n'), { offsetRead: true, sha256: true })
        assert.deepEqual(parseCapabilities('tabby-offset-ok\r\n'), { offsetRead: true, sha256: false })
        assert.deepEqual(parseCapabilities(`'command' is not recognized as an internal or external command`), { offsetRead: false, sha256: false })
        assert.deepEqual(parseCapabilities(''), { offsetRead: false, sha256: false })
    })

    it('parses sha256sum output', () => {
        const digest = 'de20257fb3e82eba2025d80a16f2d0415882f78decc857741b0bbb8c8101b011'
        assert.equal(parseSha256(`${digest}  /home/test/files/large.bin\n`), digest)
        assert.equal(parseSha256(`\\${digest}  /tmp/odd\\nname\n`), digest)
        assert.equal(parseSha256(`${digest.toUpperCase()} *x`), digest)
        assert.equal(parseSha256('sha256sum: /x: No such file or directory'), null)
        assert.equal(parseSha256(digest.substring(1)), null)
    })
})

describe('listing', () => {
    const entries = [
        entry('b.txt', { size: 10, modified: 300 }),
        entry('zdir', { isDirectory: true, modified: 100 }),
        entry('a10.txt', { size: 30, modified: 200 }),
        entry('a2.txt', { size: 20, modified: 400, mode: 0o600 }),
        entry('.hidden', { size: 5 }),
        entry('Adir', { isDirectory: true, modified: 500 }),
    ]
    const names = (list: FileEntry[]) => list.map(x => x.name)

    it('sorts by name with directories first and numbers in natural order', () => {
        assert.deepEqual(names(sortEntries(entries, { column: 'name', ascending: true })), ['Adir', 'zdir', '.hidden', 'a2.txt', 'a10.txt', 'b.txt'])
        assert.deepEqual(names(sortEntries(entries, { column: 'name', ascending: false })), ['zdir', 'Adir', 'b.txt', 'a10.txt', 'a2.txt', '.hidden'])
    })

    it('sorts by size, date and permissions', () => {
        assert.deepEqual(names(sortEntries(entries, { column: 'size', ascending: false })), ['Adir', 'zdir', 'a10.txt', 'a2.txt', 'b.txt', '.hidden'])
        assert.deepEqual(names(sortEntries(entries, { column: 'modified', ascending: true })), ['zdir', 'Adir', '.hidden', 'a10.txt', 'b.txt', 'a2.txt'])
        assert.equal(names(sortEntries(entries, { column: 'mode', ascending: true }))[2], 'a2.txt')
        assert.deepEqual(names(entries)[0], 'b.txt', 'the input is not reordered')
    })

    it('filters by text and hides dotfiles unless asked', () => {
        assert.deepEqual(names(filterEntries(entries, { text: '', showHidden: false })), ['b.txt', 'zdir', 'a10.txt', 'a2.txt', 'Adir'])
        assert.equal(filterEntries(entries, { text: '', showHidden: true }), entries)
        assert.deepEqual(names(filterEntries(entries, { text: ' DIR ', showHidden: true })), ['zdir', 'Adir'])
        assert.deepEqual(names(filterEntries(entries, { text: 'hid', showHidden: false })), [])
    })

    it('precomputes what a row shows', () => {
        const rows = buildRows(entries, { text: 'a2', showHidden: true }, { column: 'name', ascending: true })
        assert.equal(rows.length, 1)
        assert.equal(rows[0].sizeText, '20 B')
        assert.equal(rows[0].modeText, '-rw-------')
        assert.match(rows[0].modifiedText, /^1970-01-01 \d\d:\d\d$/)
        const [dir] = buildRows([entry('d', { isDirectory: true, mode: 0o755 })], { text: '', showHidden: true }, { column: 'name', ascending: true })
        assert.equal(dir.sizeText, '')
        assert.equal(dir.modeText, 'drwxr-xr-x')
    })

    it('sorts and filters 20000 entries quickly', () => {
        const many = Array.from({ length: 20000 }, (_, i) => entry(`file-${(i * 7919) % 20000}.dat`, { size: i }))
        const started = Date.now()
        const rows = buildRows(many, { text: 'file-1', showHidden: false }, { column: 'name', ascending: true })
        assert.ok(rows.length > 1000)
        assert.ok(Date.now() - started < 1500, `took ${Date.now() - started} ms`)
    })

    it('formats modes like ls', () => {
        assert.equal(formatMode(0o100644, false, false), '-rw-r--r--')
        assert.equal(formatMode(0o40755, true, false), 'drwxr-xr-x')
        assert.equal(formatMode(0o120777, false, true), 'lrwxrwxrwx')
        assert.equal(formatMode(0o104755, false, false), '-rwsr-xr-x')
        assert.equal(formatMode(0o102644, false, false), '-rw-r-Sr--')
        assert.equal(formatMode(0o41777, true, false), 'drwxrwxrwt')
        assert.equal(formatMode(0, false, false), '')
    })

    it('converts modes to and from octal text', () => {
        assert.equal(modeToOctal(0o100644), '644')
        assert.equal(modeToOctal(0o104755), '4755')
        assert.equal(modeToOctal(0o40007), '007')
        assert.equal(parseOctal('755'), 0o755)
        assert.equal(parseOctal(' 0644 '), 0o644)
        assert.equal(parseOctal('4755'), 0o4755)
        assert.equal(parseOctal('888'), null)
        assert.equal(parseOctal('75'), null)
        assert.equal(parseOctal('rwx'), null)
    })

    it('formats sizes', () => {
        assert.equal(formatSize(0), '0 B')
        assert.equal(formatSize(1023), '1023 B')
        assert.equal(formatSize(1536), '1.5 KB')
        assert.equal(formatSize(314572800), '300 MB')
        assert.equal(formatSize(5 * 1024 ** 3), '5.0 GB')
    })
})

describe('ListSelection', () => {
    it('click selects one row, Ctrl toggles, Shift extends from the anchor', () => {
        const s = new ListSelection()
        s.click(3)
        assert.deepEqual(s.indexes(), [3])
        s.click(5, { toggle: true })
        assert.deepEqual(s.indexes(), [3, 5])
        s.click(3, { toggle: true })
        assert.deepEqual(s.indexes(), [5])
        s.click(5)
        s.click(8, { range: true })
        assert.deepEqual(s.indexes(), [5, 6, 7, 8])
        s.click(2, { range: true })
        assert.deepEqual(s.indexes(), [2, 3, 4, 5], 'the anchor stays where the range began')
        assert.equal(s.cursor, 2)
        s.click(9)
        assert.deepEqual(s.indexes(), [9])
    })

    it('Ctrl+Shift adds a range to what is selected', () => {
        const s = new ListSelection()
        s.click(0)
        s.click(5, { toggle: true })
        s.click(7, { toggle: true, range: true })
        assert.deepEqual(s.indexes(), [0, 5, 6, 7])
    })

    it('arrows move the cursor and the selection, Shift+arrows extend it', () => {
        const s = new ListSelection()
        s.move(1, 10)
        assert.deepEqual(s.indexes(), [0], 'the first Down lands on the first row')
        s.move(1, 10)
        s.move(1, 10, { range: true })
        s.move(1, 10, { range: true })
        assert.deepEqual(s.indexes(), [1, 2, 3])
        s.move(-1, 10, { range: true })
        assert.deepEqual(s.indexes(), [1, 2])
        s.move(100, 10)
        assert.deepEqual(s.indexes(), [9], 'clamped to the last row')
        s.move(-100, 10)
        assert.equal(s.cursor, 0)
    })

    it('Up on a fresh list starts from the bottom, and an empty list selects nothing', () => {
        const s = new ListSelection()
        s.move(-1, 4)
        assert.equal(s.cursor, 3)
        s.move(1, 0)
        assert.equal(s.size, 0)
        assert.equal(s.cursor, -1)
    })

    it('selects all, and a right click keeps a selection it lands in', () => {
        const s = new ListSelection()
        s.selectAll(4)
        assert.equal(s.size, 4)
        s.contextClick(2)
        assert.equal(s.size, 4)
        assert.equal(s.cursor, 2)
        s.set([1])
        s.contextClick(3)
        assert.deepEqual(s.indexes(), [3])
        s.clear()
        assert.equal(s.has(3), false)
    })
})

describe('virtual scroll', () => {
    it('renders only the rows around the viewport', () => {
        const range = visibleRange(28 * 1000, 560, 28, 4000, 8)
        assert.deepEqual(range, { start: 992, end: 1028, offset: 992 * 28, totalHeight: 4000 * 28 })
        assert.ok(range.end - range.start < 40, 'a few dozen rows in the DOM for 4000 files')
    })

    it('handles the edges', () => {
        assert.deepEqual(visibleRange(0, 560, 28, 0), { start: 0, end: 0, offset: 0, totalHeight: 0 })
        assert.equal(visibleRange(0, 560, 28, 5).end, 5)
        assert.equal(visibleRange(0, 560, 28, 4000).start, 0)
        assert.equal(visibleRange(1e9, 560, 28, 4000).end, 4000, 'a stale scroll position past the end still shows the last rows')
        assert.ok(visibleRange(1e9, 560, 28, 4000).start >= 4000 - 20 - 8 - 1)
        assert.equal(visibleRange(0, 0, 28, 100, 0).end, 1, 'an unmeasured viewport renders at least a row')
    })

    it('scrolls just enough to reveal a row', () => {
        assert.equal(scrollTopToReveal(5, 0, 280, 28), 0)
        assert.equal(scrollTopToReveal(10, 0, 280, 28), 28)
        assert.equal(scrollTopToReveal(2, 280, 280, 28), 56)
    })
})
