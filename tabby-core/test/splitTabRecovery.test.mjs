// SplitTabComponent: saving and recovering splits with panes that cannot be recovered
// (e.g. the output viewer of tabby-blocks). The real classes are loaded from source, since the
// Angular component cannot be constructed outside Electron.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

function load () {
    const file = '../src/components/splitTab.component.ts'
    const ast = ts.createSourceFile(file, readFileSync(new URL(file, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true)
    const text = name => ast.statements.find(n => n.name?.text === name).getText(ast).replace(/^export /, '')
    const split = ast.statements.find(n => n.name?.text === 'SplitTabComponent')
    const methods = ['getRecoveryToken', 'recoverContainer']
        .map(name => split.members.find(m => m.name?.getText(ast) === name).getText(ast)).join('\n')
    const code = ts.transpileModule(
        `${text('SplitContainer')}\n${text('hasRecoverableTab')}\nclass Split { ${methods} }\nreturn { SplitContainer, Split }`,
        { compilerOptions: { target: ts.ScriptTarget.ES2020 } },
    ).outputText
    return new Function(code)()
}

const { SplitContainer, Split } = load()

function split () {
    return Object.assign(new Split(), {
        root: new SplitContainer(),
        tabRecovery: {
            recoverTab: async token => token.broken ? null : token,
            getFullRecoveryToken: async tab => tab.token,
        },
        tabsService: { create: token => ({ id: token.id }) },
        attachTabView: () => null,
    })
}

const state = (children, ratios) => ({ type: 'app:split-tab', orientation: 'h', children, ratios })

async function recover (saved) {
    const tab = split()
    await tab.recoverContainer(tab.root, saved)
    return { ids: tab.root.children.map(x => x.id), ratios: tab.root.ratios }
}

test('a pane that was not saved gives its space to the others', async () => {
    assert.deepEqual(await recover(state([{ id: 1 }, null], [0.5, 0.5])), { ids: [1], ratios: [1] })
    assert.deepEqual(await recover(state([null, { id: 1 }, { id: 2 }], [0.5, 0.125, 0.375])), { ids: [1, 2], ratios: [0.25, 0.75] })
})

test('a pane whose recovery fails does too', async () => {
    assert.deepEqual(await recover(state([{ broken: true }, { id: 1 }, { id: 2 }], [0.5, 0.125, 0.375])), { ids: [1, 2], ratios: [0.25, 0.75] })
})

test('a complete split and a nested one keep their sizes', async () => {
    assert.deepEqual(await recover(state([{ id: 1 }, { id: 2 }], [0.25, 0.75])), { ids: [1, 2], ratios: [0.25, 0.75] })
    assert.deepEqual(await recover(state([state([null], [1]), { id: 2 }], [0.5, 0.5])), { ids: [2], ratios: [1] })
})

test('a split with nothing to recover is not saved', async () => {
    const tab = split()
    const nested = new SplitContainer()
    nested.children = [{ token: null }]
    nested.ratios = [1]
    tab.root.children = [{ token: null }, nested]
    tab.root.ratios = [0.5, 0.5]
    assert.equal(await tab.getRecoveryToken(), null)
    nested.children.push({ token: { type: 'app:local-tab' } })
    assert.equal((await tab.getRecoveryToken()).type, 'app:split-tab')
})
