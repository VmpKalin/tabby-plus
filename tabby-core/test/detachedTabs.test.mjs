// AppService.detachTab / attachTab: tabs that keep running without a tab header (parked tabs).
// The real class is loaded from source with its collaborators replaced, since the Angular
// app cannot be constructed outside Electron.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'
import * as rxjs from 'rxjs'

function loadAppService () {
    const file = '../src/services/app.service.ts'
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    const ast = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const cls = ast.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'AppService')
    const text = cls.getText(ast)
        .replace(/@Injectable\([^)]*\)\s*/, '')
        .replace(/@Inject\([^)]*\)\s*/g, '')
        .replace(/^export /, '')
    const code = ts.transpileModule(`${text}; return AppService`, {
        compilerOptions: { target: ts.ScriptTarget.ES2020 },
    }).outputText
    const bindings = {
        Subject: rxjs.Subject,
        BehaviorSubject: rxjs.BehaviorSubject,
        AsyncSubject: rxjs.AsyncSubject,
        takeUntil: rxjs.takeUntil,
        debounceTime: rxjs.debounceTime,
        SplitTabComponent: class { },
        // The periodic recovery save would keep the test process alive
        setInterval: () => 0,
        setImmediate: fn => fn(),
    }
    return new Function(...Object.keys(bindings), code)(...Object.values(bindings))
}

const AppService = loadAppService()

function makeTab (name, { closable = true } = {}) {
    const destroyed = new rxjs.Subject()
    const tab = {
        name,
        title: name,
        customTitle: '',
        pinned: false,
        destroyedWith: null,
        destroyed$: destroyed,
        titleChange$: new rxjs.Subject(),
        recoveryStateChangedHint$: new rxjs.Subject(),
        canClose: async () => closable,
        clearActivity () { },
        emitFocused () { },
        emitBlurred () { },
        emitVisibility () { },
        destroy (skipDestroyedEvent = false) {
            if (tab.destroyedWith !== null) {
                return
            }
            tab.destroyedWith = { skipDestroyedEvent }
            if (!skipDestroyedEvent) {
                destroyed.next()
            }
            destroyed.complete()
        },
    }
    return tab
}

function fixture ({ lastTabClosesWindow = true } = {}) {
    const events = []
    const host = { closed: 0 }
    const app = new AppService(
        { store: { appearance: { lastTabClosesWindow }, recoverTabs: true }, ready$: { toPromise: () => new Promise(() => null) } },
        { emitReady () { } },
        { windowFocused$: new rxjs.Subject(), setTitle () { }, close () { host.closed++ } },
        { saveTabs: async () => null, getFullRecoveryToken: async () => null, enabled: true },
        { create: () => { throw new Error('not used') } },
        {},
        {},
        { isMainWindow: true },
    )
    app.tabOpened$.subscribe(t => events.push(`opened:${t.name}`))
    app.tabRemoved$.subscribe(t => events.push(`removed:${t.name}`))
    app.tabClosed$.subscribe(t => events.push(`closed:${t.name}`))
    return { app, events, host }
}

const settle = () => new Promise(resolve => setTimeout(resolve, 0))
const names = tabs => tabs.map(x => x.name)

test('detaching hides the tab but neither removes its body nor closes it', () => {
    const { app, events } = fixture()
    const [a, b, c] = ['a', 'b', 'c'].map(x => makeTab(x))
    for (const tab of [a, b, c]) {
        app.addTabRaw(tab)
    }
    app.selectTab(b)
    events.length = 0

    app.detachTab(b)

    assert.deepEqual(names(app.tabs), ['a', 'c'])
    assert.deepEqual(names(app.detachedTabs), ['b'])
    assert.equal(b.destroyedWith, null)
    // tabRemoved$ is what makes the app root drop the tab body
    assert.deepEqual(events, [])
    assert.notEqual(app.activeTab, b)
    assert.ok(app.tabs.includes(app.activeTab))
    assert.ok(!app.mruTabs.includes(b))
})

test('detaching something that is not a top-level tab does nothing', () => {
    const { app } = fixture()
    const a = makeTab('a')
    app.addTabRaw(a)
    app.detachTab(makeTab('stranger'))
    app.detachTab(a)
    app.detachTab(a)
    assert.deepEqual(names(app.detachedTabs), ['a'])
})

test('attaching puts the same tab back at the end, selected, without opening it twice', () => {
    const { app, events } = fixture()
    const [a, b, c] = ['a', 'b', 'c'].map(x => makeTab(x))
    for (const tab of [a, b, c]) {
        app.addTabRaw(tab)
    }
    app.detachTab(a)
    events.length = 0
    let changes = 0
    app.tabsChanged$.subscribe(() => changes++)

    app.attachTab(a)

    assert.deepEqual(names(app.tabs), ['b', 'c', 'a'])
    assert.deepEqual(app.detachedTabs, [])
    assert.equal(app.activeTab, a)
    // a second tabOpened$ would mount a second tab body for the same tab
    assert.deepEqual(events, [])
    assert.equal(changes, 1)

    app.attachTab(a)
    app.attachTab(makeTab('stranger'))
    assert.deepEqual(names(app.tabs), ['b', 'c', 'a'])
})

test('attaching at an index', () => {
    const { app } = fixture()
    const [a, b, c] = ['a', 'b', 'c'].map(x => makeTab(x))
    for (const tab of [a, b, c]) {
        app.addTabRaw(tab)
    }
    app.detachTab(c)
    app.attachTab(c, 0)
    assert.deepEqual(names(app.tabs), ['c', 'a', 'b'])
})

test('a re-attached tab that later closes is cleaned up exactly once', () => {
    const { app, events } = fixture({ lastTabClosesWindow: false })
    const [a, b] = ['a', 'b'].map(x => makeTab(x))
    app.addTabRaw(a)
    app.addTabRaw(b)
    app.detachTab(a)
    app.attachTab(a)
    events.length = 0
    a.destroy()
    assert.deepEqual(events, ['removed:a', 'closed:a'])
    assert.deepEqual(names(app.tabs), ['b'])
})

test('parking the last visible tab does not close the window', async () => {
    const { app, host } = fixture()
    const a = makeTab('a')
    app.addTabRaw(a)
    app.detachTab(a)
    await settle()
    assert.equal(host.closed, 0)
    assert.equal(app.activeTab, null)
})

test('closing the last visible tab keeps the window while detached tabs are running', async () => {
    const { app, host } = fixture()
    const [a, b] = ['a', 'b'].map(x => makeTab(x))
    app.addTabRaw(a)
    app.addTabRaw(b)
    app.detachTab(a)

    b.destroy()
    await settle()
    assert.equal(host.closed, 0)

    // once it is back and closed as an ordinary tab, the setting applies again
    app.attachTab(a)
    a.destroy()
    await settle()
    assert.equal(host.closed, 1)
})

test('a detached tab ending on its own is forgotten and never closes the window', async () => {
    const { app, events, host } = fixture()
    const a = makeTab('a')
    app.addTabRaw(a)
    app.detachTab(a)
    events.length = 0

    a.destroy()
    await settle()

    assert.deepEqual(app.detachedTabs, [])
    assert.deepEqual(events, ['removed:a', 'closed:a'])
    assert.equal(host.closed, 0)
})

test('without detached tabs the last tab still closes the window', async () => {
    const { app, host } = fixture()
    const a = makeTab('a')
    app.addTabRaw(a)
    a.destroy()
    await settle()
    assert.equal(host.closed, 1)

    const off = fixture({ lastTabClosesWindow: false })
    const b = makeTab('b')
    off.app.addTabRaw(b)
    b.destroy()
    await settle()
    assert.equal(off.host.closed, 0)
})

test('closing the window asks and destroys detached tabs too', async () => {
    const { app } = fixture()
    const [a, b] = ['a', 'b'].map(x => makeTab(x))
    app.addTabRaw(a)
    app.addTabRaw(b)
    app.detachTab(b)

    assert.equal(await app.closeAllTabs(), true)
    assert.deepEqual(a.destroyedWith, { skipDestroyedEvent: true })
    assert.deepEqual(b.destroyedWith, { skipDestroyedEvent: true })
})

test('a detached tab that refuses to close keeps the window and every tab alive', async () => {
    const { app } = fixture()
    const a = makeTab('a')
    const busy = makeTab('busy', { closable: false })
    app.addTabRaw(a)
    app.addTabRaw(busy)
    app.detachTab(busy)

    assert.equal(await app.closeAllTabs(), false)
    assert.equal(a.destroyedWith, null)
    assert.equal(busy.destroyedWith, null)
})
