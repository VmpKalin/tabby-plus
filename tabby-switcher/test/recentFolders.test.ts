import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RecentFolder, folderKey, folderTitle, normalizeFolderPath, sanitizeRecentFolders, touchRecentFolder } from '../src/recentFolders'

const NOW = 1_800_000_000_000
const posix = { limit: 5, windows: false }
const windows = { limit: 5, windows: true }

describe('normalizeFolderPath', () => {
    it('drops trailing separators but keeps roots', () => {
        assert.equal(normalizeFolderPath('/home/me/', false), '/home/me')
        assert.equal(normalizeFolderPath('/', false), '/')
        assert.equal(normalizeFolderPath('///', false), '/')
        assert.equal(normalizeFolderPath('C:\\Users\\me\\', true), 'C:\\Users\\me')
        assert.equal(normalizeFolderPath('C:/Users/me/', true), 'C:/Users/me')
        assert.equal(normalizeFolderPath('C:\\', true), 'C:\\')
        assert.equal(normalizeFolderPath('c:', true), 'c:\\')
        assert.equal(normalizeFolderPath('\\\\server\\share\\dir\\', true), '\\\\server\\share\\dir')
    })
})

describe('folderKey', () => {
    it('treats case and slash direction as the same folder on Windows only', () => {
        assert.equal(folderKey('C:/Users/Me/', true), folderKey('c:\\users\\me', true))
        assert.notEqual(folderKey('/home/Me', false), folderKey('/home/me', false))
    })
})

describe('folderTitle', () => {
    it('is the last segment, or the path itself for a root', () => {
        assert.equal(folderTitle('/home/me/projects/api'), 'api')
        assert.equal(folderTitle('C:\\Users\\me\\tabby-plus'), 'tabby-plus')
        assert.equal(folderTitle('/'), '/')
        assert.equal(folderTitle('C:\\'), 'C:\\')
        assert.equal(folderTitle('/srv'), 'srv')
    })
})

describe('touchRecentFolder', () => {
    it('adds a new folder at the front', () => {
        const list = touchRecentFolder([{ path: '/a', lastUsed: 1 }], '/b/', NOW, posix)
        assert.deepEqual(list, [{ path: '/b', lastUsed: NOW }, { path: '/a', lastUsed: 1 }])
    })

    it('moves a known folder to the front without duplicating it', () => {
        const before: RecentFolder[] = [{ path: '/a', lastUsed: 3 }, { path: '/b', lastUsed: 2 }, { path: '/c', lastUsed: 1 }]
        const list = touchRecentFolder(before, '/c', NOW, posix)
        assert.deepEqual(list?.map(x => x.path), ['/c', '/a', '/b'])
        assert.equal(list![0].lastUsed, NOW)
        assert.equal(before.length, 3)
    })

    it('recognises the same Windows folder in another spelling', () => {
        const list = touchRecentFolder([{ path: 'C:\\Work\\Api', lastUsed: 1 }, { path: 'D:\\x', lastUsed: 0 }], 'c:/work/api/', NOW, windows)
        assert.deepEqual(list?.map(x => x.path), ['c:/work/api', 'D:\\x'])
    })

    it('keeps the list bounded, dropping the least recent', () => {
        let list: RecentFolder[] = []
        for (let i = 0; i < 8; i++) {
            list = touchRecentFolder(list, `/dir${i}`, NOW + i, posix) ?? list
        }
        assert.deepEqual(list.map(x => x.path), ['/dir7', '/dir6', '/dir5', '/dir4', '/dir3'])
    })

    it('changes nothing when the front folder is seen again within a minute', () => {
        const list: RecentFolder[] = [{ path: '/a', lastUsed: NOW }]
        assert.equal(touchRecentFolder(list, '/a', NOW + 30_000, posix), null)
        assert.notEqual(touchRecentFolder(list, '/a', NOW + 61_000, posix), null)
    })

    it('remembers which profile the folder was seen in', () => {
        const list = touchRecentFolder([], '/home/me/src', NOW, { ...posix, profileId: 'local:wsl' })
        assert.deepEqual(list, [{ path: '/home/me/src', lastUsed: NOW, profileId: 'local:wsl' }])
        // Seen again at once, but in another profile: that is worth storing
        assert.notEqual(touchRecentFolder(list!, '/home/me/src', NOW + 1, { ...posix, profileId: 'local:other' }), null)
    })

    it('skips ignored folders, in any spelling', () => {
        assert.equal(touchRecentFolder([], '/home/me/', NOW, { ...posix, ignore: ['/home/me'] }), null)
        assert.equal(touchRecentFolder([], 'c:\\users\\me', NOW, { ...windows, ignore: ['C:\\Users\\Me\\'] }), null)
        assert.equal(touchRecentFolder([], '  ', NOW, posix), null)
    })
})

describe('sanitizeRecentFolders', () => {
    it('drops whatever is not a folder entry', () => {
        assert.deepEqual(sanitizeRecentFolders(undefined), [])
        assert.deepEqual(sanitizeRecentFolders('nope'), [])
        assert.deepEqual(
            sanitizeRecentFolders([null, 5, { path: '' }, { path: '/a' }, { path: '/b', lastUsed: 7, profileId: 'p', extra: true }]),
            [{ path: '/a', lastUsed: 0 }, { path: '/b', lastUsed: 7, profileId: 'p' }],
        )
    })
})
