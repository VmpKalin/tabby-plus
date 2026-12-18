// Drives the running demo app over the Chrome DevTools protocol and saves the pictures the video
// and the README are made of. Usage: node capture.mjs [scene…]   (app started with port 9333)
import fs from 'node:fs'
import path from 'node:path'
import url from 'node:url'

const OUT = path.join(path.dirname(url.fileURLToPath(import.meta.url)), '..', 'public', 'shots')
fs.mkdirSync(OUT, { recursive: true })

let targets
for (let attempt = 0; !targets; attempt++) {
    // The app needs a while to start
    targets = await fetch('http://127.0.0.1:9333/json').then(r => r.json()).catch(() => null)
    if (!targets?.some(x => x.type === 'page')) { targets = null; if (attempt > 60) { throw new Error('the app is not running') } await new Promise(resolve => setTimeout(resolve, 1000)) }
}
const socket = new WebSocket(targets.find(x => x.type === 'page' && !x.url.startsWith('devtools')).webSocketDebuggerUrl)
await new Promise(resolve => { socket.onopen = resolve })
const pending = new Map()
let id = 0
socket.onmessage = event => { const data = JSON.parse(event.data); pending.get(data.id)?.(data); pending.delete(data.id) }
const send = (method, params = {}) => new Promise(resolve => { pending.set(++id, resolve); socket.send(JSON.stringify({ id, method, params })) })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const run = async expression => {
    const { result } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) { throw new Error(result.exceptionDetails.exception?.description ?? 'failed') }
    return result.result.value
}
const shot = async name => {
    const { result } = await send('Page.captureScreenshot')
    fs.writeFileSync(path.join(OUT, `${name}.png`), Buffer.from(result.data, 'base64'))
    console.log('saved', name)
}
const MOD = { alt: 1, ctrl: 2, cmd: 4, shift: 8 }
const key = async (name, code, vk, ...mods) => {
    const modifiers = mods.reduce((a, x) => a | MOD[x], 0)
    const text = name === 'Enter' ? '\r' : undefined
    await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key: name, code, windowsVirtualKeyCode: vk, modifiers, text })
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: name, code, windowsVirtualKeyCode: vk, modifiers })
    await sleep(250)
}
const cmdShift = letter => key(letter, `Key${letter}`, letter.charCodeAt(0), 'cmd', 'shift')
const enter = () => key('Enter', 'Enter', 13)
const escape = () => key('Escape', 'Escape', 27)
const type = async (text, each) => {
    for (const char of text) {
        await send('Input.insertText', { text: char })
        await sleep(each ? 120 : 15)
        await each?.()
    }
}
const command = async text => { await type(text); await enter(); await sleep(700) }
/** Clicks like a person does: by position */
const click = async (selector, text = '') => {
    const at = await run(`(() => {
        const all = [...document.querySelectorAll(${JSON.stringify(selector)})].filter(x => x.offsetParent)
        const found = all.find(x => x.innerText.trim() === ${JSON.stringify(text)}) ?? all.find(x => x.innerText.includes(${JSON.stringify(text)}))
        if (!found) { return null }
        found.scrollIntoView({ block: 'nearest' })
        const r = found.getBoundingClientRect()
        return [r.x + Math.min(r.width / 2, 120), r.y + r.height / 2]
    })()`)
    if (!at) { throw new Error(`nothing to click: ${selector} ${text}`) }
    const [x, y] = at
    for (const kind of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type: kind, x, y, button: kind === 'mouseMoved' ? 'none' : 'left', clickCount: 1 })
    }
    await sleep(300)
}
const park = () => send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 900, y: 860 })
const servers = async () => { await cmdShift('L'); await sleep(1200) }
const connect = async name => { await servers(); await click('servers-tab .server', name); await sleep(4500) }
const app = `window.ng.getComponent(document.querySelector('app-root')).app`
const rename = title => run(`(() => { const t = ${app}.activeTab; t.setTitle(${JSON.stringify(title)}); t.customTitle = ${JSON.stringify(title)}; return 1 })()`)

const scenes = {
    /** Opens the tabs the other scenes show */
    async sessions () {
        while (!await run(`!!document.querySelector('.xterm')`)) { await sleep(500) }
        await run(`require('@electron/remote').getCurrentWindow().setContentSize(1440, 900); 1`)
        await sleep(1500)
        await command('cd ~/projects/shop-api && clear'); await rename('shop-api')
        await connect('db-1'); await connect('web-1')
        await command('clear; logs -f')
        await run(`window.ng.getComponent(document.querySelector('app-root')).hotkeys.trigger('split-right'); 1`)
        await sleep(6000)
        await command('clear; ll ~/backups ~/app; status')
        await park(); await sleep(1500); await shot('terminal')
    },
    async servers () {
        await servers(); await park(); await shot('servers-0')
        let n = 0
        // Invented addresses cannot answer: the result of the check is filled in for the picture
        await run(`(() => { const p = window.ng.getComponent(document.querySelector('servers-tab'))
            const result = { bastion: 'indirect', 'db-1': 'indirect', 'web-1': 'indirect', 'web-2': 'indirect', 'worker-1': 'indirect', 'staging-web1': 24, 'staging-web2': 26, 'staging-web3': 25, 'staging-db': 31, 'staging-replica': 'down', grafana: 28, loki: 29 }
            for (const v of p.views) { for (const r of v.rows) { p.reachability.set(r.row.profile.id, result[r.name]) } } return 1 })()`)
        await click('servers-tab input.filter'); await sleep(400); await park(); await shot('servers-1')
        await type('staging', async () => { await shot(`servers-type-${++n}`) })
        await escape()
    },
    async switcher () {
        await click('tab-header', 'web-1')
        await key(' ', 'Space', 32, 'ctrl', 'shift'); await sleep(900); await shot('switcher-0')
        let n = 0
        await type('db', async () => { await shot(`switcher-type-${++n}`) })
        await escape()
    },
    async snippets () {
        await click('tab-header', 'db-1'); await command('clear')
        await cmdShift('S'); await sleep(900); await shot('snippets')
        await type('logs'); await sleep(300); await enter(); await sleep(700); await shot('snippets-variables')
        await escape(); await escape()
    },
    async sftp () {
        await click('tab-header', 'web-1'); await cmdShift('Y'); await park(); await sleep(3500)
        const pane = n => `window.ng.getComponent(document.querySelectorAll('sftp-plus-pane')[${n}])`
        await run(`${pane(0)}.navigate(require('os').homedir() + '/projects/shop-api')`)
        await run(`${pane(1)}.navigate('/home/deploy/backups')`)
        await sleep(800)
        await click('sftp-plus-pane .file-row', 'release-2.14.0.tar.gz')
        await key('F5', 'F5', 116); await park(); await sleep(2500); await shot('sftp')
    },
    async hostkey () {
        await connect('worker-1'); await park(); await shot('hostkey'); await escape()
    },
    async collapsed () {
        await click('tab-header', 'web-1'); await cmdShift('B'); await sleep(1500); await park(); await shot('collapsed'); await cmdShift('B')
    },
}

for (const name of process.argv.length > 2 ? process.argv.slice(2) : Object.keys(scenes)) {
    await scenes[name]()
}
socket.close()
