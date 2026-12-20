import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_ALPHABET, assignLabels, generateLabels, keyToChar, sanitizeAlphabet, typeKey } from '../src/model/labels.ts'
import { ALL, find } from './helpers.ts'

function assertPrefixFree (labels: string[]) {
    assert.equal(new Set(labels).size, labels.length, 'unique')
    for (const a of labels) {
        for (const b of labels) {
            assert.ok(a === b || !b.startsWith(a), `${a} starts ${b}`)
        }
    }
}

describe('sanitizeAlphabet', () => {
    it('keeps letters and digits once, lower-case', () => {
        assert.equal(sanitizeAlphabet('AaSsdf;  1!1'), 'asdf1')
    })

    it('falls back when nothing usable is left', () => {
        for (const value of ['', 'a', 'AAA', ';;;', null, 5, undefined]) {
            assert.equal(sanitizeAlphabet(value), DEFAULT_ALPHABET)
        }
    })

    it('starts the default with the home row', () => {
        assert.ok(DEFAULT_ALPHABET.startsWith('asdfghjkl'))
        assert.equal(new Set(DEFAULT_ALPHABET).size, 26)
    })
})

describe('generateLabels', () => {
    it('uses single letters in alphabet order while they last', () => {
        assert.deepEqual(generateLabels(3, 'asdf'), ['a', 's', 'd'])
        assert.deepEqual(generateLabels(4, 'asdf'), ['a', 's', 'd', 'f'])
        assert.deepEqual(generateLabels(0, 'asdf'), [])
    })

    it('gives up as few single letters as needed', () => {
        assert.deepEqual(generateLabels(5, 'asdf'), ['a', 's', 'd', 'fa', 'fs'])
        assert.deepEqual(generateLabels(7, 'asdf'), ['a', 's', 'd', 'fa', 'fs', 'fd', 'ff'])
        assert.deepEqual(generateLabels(8, 'asdf'), ['a', 's', 'da', 'ds', 'dd', 'df', 'fa', 'fs'])
    })

    it('is prefix-free and complete for every count, well past the alphabet size', () => {
        for (const alphabet of ['ab', 'asd', 'asdfghjkl', DEFAULT_ALPHABET]) {
            for (const count of [1, 2, 3, 5, 9, 10, 26, 27, 51, 52, 100, 500, 700]) {
                const labels = generateLabels(count, alphabet)
                assert.equal(labels.length, count)
                assertPrefixFree(labels)
                assert.ok(labels.every(x => [...x].every(c => alphabet.includes(c))))
                // No label is longer than needed
                const needed = Math.max(1, Math.ceil(Math.log(count) / Math.log(alphabet.length) - 1e-9))
                assert.ok(Math.max(...labels.map(x => x.length)) <= needed, `${alphabet} ${count}`)
                // Shortest first
                assert.deepEqual(labels.map(x => x.length), labels.map(x => x.length).sort((a, b) => a - b))
            }
        }
    })

    it('keeps 26 matches at one key and 500 at two', () => {
        assert.ok(generateLabels(26, DEFAULT_ALPHABET).every(x => x.length === 1))
        const labels = generateLabels(500, DEFAULT_ALPHABET)
        assert.ok(labels.every(x => x.length <= 2))
        assert.equal(labels.filter(x => x.length === 1).length, 7)
    })
})

describe('assignLabels', () => {
    it('gives the shortest labels to the bottom rows and one label per text', () => {
        const matches = find(['10.0.0.1 10.0.0.2', '10.0.0.3 10.0.0.1', '10.0.0.4'], ALL)
        const labelled = assignLabels(matches, 'asd')
        assert.deepEqual(labelled.map(x => [x.text, x.label]), [
            ['10.0.0.4', 'a'],
            ['10.0.0.3', 's'],
            ['10.0.0.1', 'da'],
            ['10.0.0.1', 'da'],
            ['10.0.0.2', 'ds'],
        ])
        assertPrefixFree([...new Set(labelled.map(x => x.label))])
        assert.equal(new Set(labelled.map(x => x.label)).size, 4)
    })
})

describe('typeKey', () => {
    const labels = ['a', 's', 'da', 'ds']

    it('chooses, narrows and cancels', () => {
        assert.deepEqual(typeKey(labels, '', 'a'), { kind: 'chosen', label: 'a' })
        assert.deepEqual(typeKey(labels, '', 'd'), { kind: 'narrowed', typed: 'd' })
        assert.deepEqual(typeKey(labels, 'd', 's'), { kind: 'chosen', label: 'ds' })
        assert.deepEqual(typeKey(labels, 'd', 'x'), { kind: 'cancelled' })
        assert.deepEqual(typeKey(labels, '', 'x'), { kind: 'cancelled' })
        assert.deepEqual(typeKey(labels, '', 'Escape'), { kind: 'cancelled' })
        assert.deepEqual(typeKey(labels, '', 'Enter'), { kind: 'cancelled' })
    })

    it('takes a key back with Backspace, and cancels when there is nothing to take back', () => {
        assert.deepEqual(typeKey(labels, 'd', 'Backspace'), { kind: 'narrowed', typed: '' })
        assert.deepEqual(typeKey(labels, '', 'Backspace'), { kind: 'cancelled' })
    })
})

describe('keyToChar', () => {
    it('takes the typed character, upper or lower case', () => {
        assert.equal(keyToChar('a', 'KeyA', 'asdf'), 'a')
        assert.equal(keyToChar('A', 'KeyA', 'asdf'), 'a')
    })

    it('falls back to the position of the key on another layout', () => {
        assert.equal(keyToChar('ф', 'KeyA', 'asdf'), 'a')
        assert.equal(keyToChar('!', 'Digit1', 'as1'), '1')
        // Dvorak: the key at the QWERTY S position types "o"
        assert.equal(keyToChar('o', 'KeyS', 'aoeu'), 'o')
    })

    it('gives nothing for other keys', () => {
        assert.equal(keyToChar('Escape', 'Escape', 'asdf'), null)
        assert.equal(keyToChar('x', 'KeyX', 'asdf'), null)
        assert.equal(keyToChar(' ', 'Space', 'asdf'), null)
        assert.equal(keyToChar('Shift', 'ShiftLeft', 'asdf'), null)
    })
})
