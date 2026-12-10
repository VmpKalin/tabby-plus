import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'fs'
import * as path from 'path'
import { fillWorkflow, shQuote, WORKFLOW_EXE_PLACEHOLDER } from '../src/automator'

test('paths are quoted for the shell', () => {
    assert.equal(shQuote('/Applications/Tabby Plus.app/Contents/MacOS/Tabby Plus'), `'/Applications/Tabby Plus.app/Contents/MacOS/Tabby Plus'`)
    assert.equal(shQuote(`/Users/o'neil/app`), `'/Users/o'\\''neil/app'`)
})

test('the placeholder is replaced by the quoted, XML-escaped executable', () => {
    const filled = fillWorkflow(`<string>${WORKFLOW_EXE_PLACEHOLDER} open "$1"</string>`, '/Apps/R&D <x>/Tabby Plus')
    assert.equal(filled, `<string>'/Apps/R&amp;D &lt;x&gt;/Tabby Plus' open "$1"</string>`)
})

test('both shipped workflows carry the placeholder and no fixed application path', () => {
    const dir = path.join(process.cwd(), 'extras', 'automator-workflows')
    const workflows = fs.readdirSync(dir).filter(x => x.endsWith('.workflow'))
    assert.deepEqual(workflows.sort(), ['Open Tabby Plus here.workflow', 'Paste path into Tabby Plus.workflow'])
    for (const workflow of workflows) {
        const document = fs.readFileSync(path.join(dir, workflow, 'Contents', 'document.wflow'), 'utf8')
        assert.ok(document.includes(WORKFLOW_EXE_PLACEHOLDER), workflow)
        assert.equal(document.includes('/Applications/'), false, workflow)
    }
})
