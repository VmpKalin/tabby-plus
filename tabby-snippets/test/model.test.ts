import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
    Snippet, duplicateSnippet, groupNames, groupSnippets, moveGroup, moveSnippet, parseTags,
    removeGroup, renameGroup, sanitizeGroupNames, sanitizeSnippets, upsertSnippet,
} from '../src/core/model.ts'

const s = (id: string, group?: string): Snippet => ({ id, name: id, command: `echo ${id}`, ...group ? { group } : {} })
const ids = (snippets: Snippet[]) => snippets.map(x => x.id)

describe('sanitizeSnippets', () => {
    it('keeps valid snippets and trims fields', () => {
        assert.deepEqual(sanitizeSnippets([{
            id: 'a', name: ' Logs ', command: 'docker logs {{c}}\n', group: ' Docker ', tags: ['x', ' x ', '', 'y', 3],
            description: ' d ', scope: { profileIds: ['p1', 'p1'], hostPattern: ' *.prod ' }, extra: true,
        }]), [{
            id: 'a', name: 'Logs', command: 'docker logs {{c}}\n', group: 'Docker', tags: ['x', 'y'],
            description: 'd', scope: { profileIds: ['p1'], hostPattern: '*.prod' },
        }])
    })

    it('drops entries without id, name or command, and duplicate ids', () => {
        assert.deepEqual(ids(sanitizeSnippets([
            s('a'), null, 'x', [], { id: 'b', name: 'b' }, { id: 'c', name: ' ', command: 'x' }, { id: '', name: 'n', command: 'x' },
            { name: 'n', command: 'x' }, { id: 'd', name: 'd', command: 5 }, s('a'), s('e'),
        ])), ['a', 'e'])
    })

    it('drops wrongly typed optional fields and empty scopes', () => {
        assert.deepEqual(sanitizeSnippets([{ id: 'a', name: 'a', command: 'x', group: 1, tags: 'x', description: {}, scope: { profileIds: 'p', hostPattern: ' ' } }]),
            [{ id: 'a', name: 'a', command: 'x' }])
    })

    it('returns an empty list for anything that is not a list', () => {
        assert.deepEqual(sanitizeSnippets(undefined), [])
        assert.deepEqual(sanitizeSnippets({ a: 1 }), [])
        assert.deepEqual(sanitizeGroupNames('x'), [])
        assert.deepEqual(sanitizeGroupNames(['a', 1, 'a', ' ']), ['a'])
    })
})

describe('groups', () => {
    const snippets = [s('1', 'B'), s('2'), s('3', 'A'), s('4', 'B'), s('5', 'C')]

    it('orders listed groups first, then the ones only snippets mention', () => {
        assert.deepEqual(groupNames(snippets, ['C', 'Empty', 'C', ' ']), ['C', 'Empty', 'B', 'A'])
    })

    it('buckets snippets, ungrouped first, empty groups included', () => {
        assert.deepEqual(groupSnippets(snippets, ['Empty']).map(g => [g.name, ids(g.snippets)]), [
            ['', ['2']], ['Empty', []], ['B', ['1', '4']], ['A', ['3']], ['C', ['5']],
        ])
    })

    it('moves a group up and down and stops at the ends', () => {
        assert.deepEqual(moveGroup(snippets, ['A', 'B', 'C'], 'B', -1), ['B', 'A', 'C'])
        assert.deepEqual(moveGroup(snippets, ['A', 'B', 'C'], 'B', 1), ['A', 'C', 'B'])
        assert.deepEqual(moveGroup(snippets, ['A', 'B', 'C'], 'A', -1), ['A', 'B', 'C'])
        assert.deepEqual(moveGroup(snippets, ['A', 'B', 'C'], 'nope', 1), ['A', 'B', 'C'])
    })

    it('renames a group on its snippets too', () => {
        const result = renameGroup(snippets, ['A', 'B', 'C'], 'B', ' Z ')
        assert.deepEqual(result.groups, ['A', 'Z', 'C'])
        assert.deepEqual(result.snippets.map(x => x.group), ['Z', undefined, 'A', 'Z', 'C'])
    })

    it('merges when renaming onto an existing group', () => {
        const result = renameGroup(snippets, ['A', 'B', 'C'], 'B', 'A')
        assert.deepEqual(result.groups, ['A', 'C'])
        assert.deepEqual(result.snippets.filter(x => x.group === 'A').length, 3)
    })

    it('ignores a rename to nothing or of an unknown group', () => {
        assert.equal(renameGroup(snippets, ['A', 'B', 'C'], 'B', ' ').snippets, snippets)
        assert.equal(renameGroup(snippets, ['A', 'B', 'C'], 'nope', 'X').snippets, snippets)
    })

    it('removes a group but keeps its snippets as ungrouped', () => {
        const result = removeGroup(snippets, ['A', 'B', 'C'], 'B')
        assert.deepEqual(result.groups, ['A', 'C'])
        assert.deepEqual(ids(result.snippets), ['1', '2', '3', '4', '5'])
        assert.ok(!('group' in result.snippets[0]))
        assert.ok(!('group' in result.snippets[3]))
    })
})

describe('snippet list operations', () => {
    const snippets = [s('1', 'B'), s('2'), s('3', 'A'), s('4', 'B'), s('5')]

    it('moves a snippet past the next one of the same group only', () => {
        assert.deepEqual(ids(moveSnippet(snippets, '1', 1)), ['4', '2', '3', '1', '5'])
        assert.deepEqual(ids(moveSnippet(snippets, '4', -1)), ['4', '2', '3', '1', '5'])
        assert.deepEqual(ids(moveSnippet(snippets, '5', -1)), ['1', '5', '3', '4', '2'])
    })

    it('does nothing at the edge of the group or for an unknown id', () => {
        assert.equal(moveSnippet(snippets, '1', -1), snippets)
        assert.equal(moveSnippet(snippets, '4', 1), snippets)
        assert.equal(moveSnippet(snippets, '3', 1), snippets)
        assert.equal(moveSnippet(snippets, 'nope', 1), snippets)
    })

    it('duplicates right after the original as an independent copy', () => {
        const source = [{ ...s('1'), tags: ['t'], scope: { profileIds: ['p'] } }, s('2')]
        const result = duplicateSnippet(source, '1', 'new', '1 (copy)')
        assert.deepEqual(ids(result), ['1', 'new', '2'])
        assert.equal(result[1].name, '1 (copy)')
        result[1].tags!.push('changed')
        result[1].scope!.profileIds!.push('q')
        assert.deepEqual(source[0].tags, ['t'])
        assert.deepEqual(source[0].scope, { profileIds: ['p'] })
    })

    it('upserts by id', () => {
        assert.deepEqual(upsertSnippet(snippets, { ...s('2'), name: 'renamed' })[1].name, 'renamed')
        assert.deepEqual(ids(upsertSnippet(snippets, s('9'))), ['1', '2', '3', '4', '5', '9'])
    })

    it('parses a tag field', () => {
        assert.deepEqual(parseTags(' docker, k8s ;docker,, '), ['docker', 'k8s'])
        assert.deepEqual(parseTags(''), [])
    })
})
