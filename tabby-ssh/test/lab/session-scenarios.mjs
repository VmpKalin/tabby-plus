import fs from 'node:fs'
import net from 'node:net'
import cp from 'node:child_process'
import { pathToFileURL } from 'node:url'

const W = process.env.WORKTREE
const src = p => pathToFileURL(W + '/tabby-ssh/src/' + p).href
const { SSHSession } = await import(src('session/ssh.ts'))
const { ForwardedPort } = await import(src('session/forwards.ts'))
const { describeSSHError, formatSSHError } = await import(src('session/errors.ts'))
const core = await import('tabby-core')
const { NgbModal } = await import('@ng-bootstrap/ng-bootstrap')
const { PasswordStorageService } = await import('harness-stub:stub:passwordStorage').catch(() => ({}))

const sleep = ms => new Promise(r => setTimeout(r, ms))
let failures = 0
function check (name, cond, extra = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -- ' + extra : ''}`)
    if (!cond) failures++
}

// --- fake services ---------------------------------------------------------------------
function makeEnv ({ stored = {}, modal = () => null, verifyHostKeys = false } = {}) {
    const env = { log: [], notifications: [], modals: [], store: { ...stored }, storeCalls: [] }
    const tokens = new Map()
    const logger = {}
    for (const level of ['debug', 'info', 'warn', 'error', 'log']) {
        logger[level] = (...a) => env.log.push(`${level}: ${a.map(String).join(' ')}`)
    }
    env.tokens = tokens
    env.injector = { get: (token, fallback) => tokens.has(token) ? tokens.get(token) : fallback }
    tokens.set(core.LogService, { create: () => logger })
    tokens.set(core.ConfigService, { store: { ssh: { agentType: 'auto', agentPath: '/nonexistent/agent.sock', verifyHostKeys, knownHosts: [] } } })
    tokens.set(core.HostAppService, { platform: 'macOS' })
    tokens.set(core.NotificationsService, { error: (...a) => env.notifications.push(a), info () {}, notice () {} })
    tokens.set(core.FileProvidersService, { retrieveFile: async p => fs.promises.readFile(p) })
    tokens.set(core.TranslateService, { instant: (s, params = {}) => s.replace(/\{(\w+)\}/g, (_, k) => params[k] ?? '') })
    tokens.set(NgbModal, {
        open: component => {
            const instance = {}
            env.modals.push({ component: component.name, instance })
            // result is decided after the caller has filled componentInstance
            const result = (async () => { await sleep(0); const r = await modal(component.name, instance); if (r === undefined || r === null) { throw new Error('dismissed') } return r })()
            result.catch(() => null)
            return { componentInstance: instance, result }
        },
    })
    return env
}

async function loadTokens () {
    // the stub classes ssh.ts itself imported
    const pw = await import('harness-stub:stub:passwordStorage')
    const kh = await import('harness-stub:stub:knownHosts')
    return { PasswordStorageService: pw.PasswordStorageService, SSHKnownHostsService: kh.SSHKnownHostsService }
}
const T = await loadTokens()

function session (env, options, name = 'lab') {
    env.tokens.set(T.PasswordStorageService, {
        loadPassword: async (profile, user) => { env.storeCalls.push(['load', user]); return env.store[`${user}@${profile.options.host}:${profile.options.port}`] ?? null },
        savePassword: async (profile, password, user) => { env.storeCalls.push(['save', user]); env.store[`${user}@${profile.options.host}:${profile.options.port}`] = password },
        deletePassword: async (profile, user) => { env.storeCalls.push(['delete', user]); delete env.store[`${user}@${profile.options.host}:${profile.options.port}`] },
        loadPrivateKeyPassword: async () => env.keyPassphrase ?? null,
        savePrivateKeyPassword: async () => null,
        deletePrivateKeyPassword: async () => { env.storeCalls.push(['delete-key-pass']) },
    })
    env.tokens.set(T.SSHKnownHostsService, { getFor: () => null, knownKeyTypes: async () => [], verify: async () => ({ accepted: true, messages: [], changedKeyUnverified: false }) })
    const profile = {
        name,
        options: {
            host: '127.0.0.1', port: 22, user: 'x', auth: null, privateKeys: [], keepaliveInterval: 0, keepaliveCountMax: 3,
            readyTimeout: null, x11: false, skipBanner: false, jumpHost: null, agentForward: false,
            algorithms: { hmac: ['hmac-sha2-256', 'hmac-sha2-256-etm@openssh.com'], kex: ['curve25519-sha256'], cipher: ['aes256-ctr', 'chacha20-poly1305@openssh.com'], serverHostKey: ['ssh-ed25519', 'rsa-sha2-256', 'ecdsa-sha2-nistp256'], compression: ['none'] },
            proxyCommand: null, forwardedPorts: [], socksProxyHost: null, httpProxyHost: null, reuseSession: true,
            ...options,
        },
    }
    const s = new SSHSession(env.injector, profile)
    env.messages = []
    s.serviceMessage$.subscribe(m => env.messages.push(m))
    return s
}

async function startExpectError (s) {
    try { await s.start(); return null } catch (e) { return e }
}
const friendlyOf = e => describeSSHError(e)
const key = n => W + '/test-env/keys/' + n
const storeDeletes = env => env.storeCalls.filter(c => c[0] === 'delete').length

async function scenario (name, fn) {
    console.log(`\n=== ${name}`)
    try {
        await Promise.race([fn(), sleep(60000).then(() => { throw new Error('SCENARIO TIMEOUT') })])
    } catch (e) {
        failures++
        console.log('FAIL  scenario threw:', e?.stack ?? e)
    }
}

// --- 1. errors ------------------------------------------------------------------------------
await scenario('connection refused keeps the stored password', async () => {
    const env = makeEnv({ stored: { 'test@127.0.0.1:1': 'secret-pw' } })
    const s = session(env, { port: 1, user: 'test', auth: 'password' })
    const e = await startExpectError(s)
    const f = friendlyOf(e)
    console.log('   ', formatSSHError(f))
    check('kind refused', f.kind === 'refused', f.kind)
    check('retryable', f.retryable)
    check('stored password untouched', env.store['test@127.0.0.1:1'] === 'secret-pw' && storeDeletes(env) === 0)
})

await scenario('DNS failure', async () => {
    const env = makeEnv()
    const e = await startExpectError(session(env, { host: 'no-such-host.invalid', user: 'u' }))
    const f = friendlyOf(e)
    console.log('   ', formatSSHError(f))
    check('kind dns', f.kind === 'dns', f.kind)
})

await scenario('silent server: default-style timeout with a clear message', async () => {
    const socks = []
    const server = net.createServer(x => socks.push(x)).listen(0, '127.0.0.1')
    await new Promise(r => server.on('listening', r))
    const env = makeEnv()
    const t0 = Date.now()
    const e = await startExpectError(session(env, { port: server.address().port, user: 'u', readyTimeout: 2000 }))
    const f = friendlyOf(e)
    console.log('   ', formatSSHError(f), `(${Date.now() - t0} ms)`)
    check('kind timeout', f.kind === 'timeout', f.kind)
    check('says after 2 s', /timed out after 2 s/.test(f.message), f.message)
    check('took about 2 s', Date.now() - t0 >= 1900 && Date.now() - t0 < 4000)
    socks.forEach(x => x.destroy()); server.close()
})

await scenario('default timeout constant is 20 s', async () => {
    const { DEFAULT_CONNECT_TIMEOUT_MS } = await import(src('session/connectTimeout.ts'))
    check('20000', DEFAULT_CONNECT_TIMEOUT_MS === 20000)
})

await scenario('rejected host key: typed error, no retry kind, password kept', async () => {
    const env = makeEnv({ verifyHostKeys: true, stored: { 'test@127.0.0.1:2202': 'test-pass' }, modal: async name => name === 'HostKeyPromptModalComponent' ? Promise.reject(new Error('no')) : null })
    const e = await startExpectError(session(env, { port: 2202, user: 'test', auth: 'password' }))
    const f = friendlyOf(e)
    console.log('   ', formatSSHError(f))
    check('kind host-key-rejected', f.kind === 'host-key-rejected', f.kind)
    check('not retryable', !f.retryable)
    check('password kept', storeDeletes(env) === 0)
    check('only one host key prompt', env.modals.filter(m => m.component === 'HostKeyPromptModalComponent').length === 1)
})

await scenario('slow host key acceptance is not cut off by the connect timeout', async () => {
    const env = makeEnv({ verifyHostKeys: true, stored: { 'test@127.0.0.1:2202': 'test-pass' }, modal: async name => { if (name === 'HostKeyPromptModalComponent') { await sleep(3500); return true } return null } })
    const s = session(env, { port: 2202, user: 'test', auth: 'password', readyTimeout: 1500 })
    const e = await startExpectError(s)
    check('connected after a 3.5 s prompt with a 1.5 s timeout', e === null && s.open, e && formatSSHError(friendlyOf(e)))
    await s.destroy()
})

// --- 2. password auth + stored password -------------------------------------------------------
await scenario('wrong stored password is deleted, then the prompt is used', async () => {
    const env = makeEnv({ stored: { 'test@127.0.0.1:2202': 'wrong-stored' }, modal: async (name, inst) => name === 'PromptModalComponent' ? { value: 'test-pass', remember: true } : null })
    const s = session(env, { port: 2202, user: 'test', auth: 'password' })
    const e = await startExpectError(s)
    check('connected', e === null && s.open, e && formatSSHError(friendlyOf(e)))
    check('rejected stored password deleted exactly once', storeDeletes(env) === 1, JSON.stringify(env.storeCalls))
    await sleep(50)
    check('new password saved after success', env.store['test@127.0.0.1:2202'] === 'test-pass')
    await s.destroy()
})

await scenario('wrong typed password: readable auth failure listing methods', async () => {
    const env = makeEnv({ modal: async name => name === 'PromptModalComponent' ? { value: 'nope', remember: true } : null })
    const s = session(env, { port: 2202, user: 'test', auth: 'password' })
    const e = await startExpectError(s)
    const f = friendlyOf(e)
    console.log('   ', formatSSHError(f))
    check('kind auth-failed', f.kind === 'auth-failed', f.kind)
    check('names account', f.message === 'Authentication failed for test@127.0.0.1:2202', f.message)
    check('lists tried + server methods', /Tried: password\./.test(f.hint) && /The server accepts: password\./.test(f.hint), f.hint)
    check('nothing saved', env.store['test@127.0.0.1:2202'] === undefined)
    check('no secret in message', !formatSSHError(f).includes('nope'))
    check('no secret in logs', !env.log.join('\n').includes('nope') && !env.messages.join('\n').includes('nope'))
})

await scenario('cancelled password prompt: cancelled, stored password of another kind untouched', async () => {
    const env = makeEnv({ modal: async () => null })
    const s = session(env, { port: 2202, user: 'test', auth: 'password' })
    const f = friendlyOf(await startExpectError(s))
    console.log('   ', formatSSHError(f))
    check('kind auth-cancelled', f.kind === 'auth-cancelled', f.kind)
    check('no delete', storeDeletes(env) === 0)
})

await scenario('key auth: wrong key then right key; bad key file readable', async () => {
    const env = makeEnv()
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: [key('missing_key'), key('id_ed25519.pub'), key('id_jump'), key('id_ed25519')] })
    const e = await startExpectError(s)
    check('connected with the 4th key', e === null && s.open, e && formatSSHError(friendlyOf(e)))
    const text = env.messages.join('\n')
    console.log('   ', env.messages.filter(m => /Could not load|Expected a private|Failed to load/.test(m)).map(m => m.replace(/\x1b\[[0-9;]*m/g, '')).join('\n    '))
    check('missing key file is readable', /was not found/.test(text), text.slice(0, 200))
    await s.destroy()
})

await scenario('encrypted key: wrong stored passphrase then prompt', async () => {
    let asked = 0
    const env = makeEnv({ modal: async name => { if (name === 'PromptModalComponent') { asked++; return { value: 'test-passphrase', remember: false } } return null } })
    env.keyPassphrase = 'wrong-passphrase'
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: [key('id_ed25519_passphrase')] })
    const e = await startExpectError(s)
    check('connected', e === null && s.open, e && formatSSHError(friendlyOf(e)))
    check('asked once', asked === 1, String(asked))
    await s.destroy()
})

await scenario('agent not available: readable service message', async () => {
    const env = makeEnv()
    const old = process.env.SSH_AUTH_SOCK
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'agent' })
    const f = friendlyOf(await startExpectError(s))
    console.log('   ', formatSSHError(f))
    console.log('   ', env.messages.map(m => m.replace(/\x1b\[[0-9;]*m/g, '')).filter(m => /gent/.test(m)).join(' | '))
    check('auth failed, not a crash', f.kind === 'auth-failed', f.kind)
    process.env.SSH_AUTH_SOCK = old
})

// --- 3. keyboard-interactive ---------------------------------------------------------------------
function kiDriver (s, answers, seen, { remember = false, cancelAt = -1 } = {}) {
    let round = 0
    s.keyboardInteractivePrompt$.subscribe(prompt => {
        seen.push({ name: prompt.name, instruction: prompt.instruction, prompts: prompt.prompts.map(p => ({ p: p.prompt, echo: p.echo })), prefilled: [...prompt.responses], username: prompt.username, profile: prompt.profile?.name, passwordLike: prompt.prompts.map((_, i) => prompt.isAPasswordPrompt(i)) })
        const mine = round++
        setTimeout(() => {
            if (mine === cancelAt) { prompt.reject(); return }
            const a = typeof answers[mine] === 'function' ? answers[mine]() : answers[mine]
            a.forEach((v, i) => { if (v !== null) prompt.responses[i] = v })
            prompt.remember = remember
            prompt.respond()
        }, 20)
    })
}

await scenario('lab-kbdmulti: two prompts in round 1, one in round 2', async () => {
    const env = makeEnv()
    const s = session(env, { port: 2205, user: 'multi', auth: 'keyboardInteractive' })
    const seen = []
    kiDriver(s, [['multi-pass', '123456'], ['yes']], seen, { remember: true })
    const e = await startExpectError(s)
    console.log('   ', JSON.stringify(seen))
    check('authenticated', e === null, e && formatSSHError(friendlyOf(e)))
    check('round 1 has both prompts together', seen[0]?.prompts.length === 2 && seen[0].name === 'Lab login')
    check('round 2 has one prompt', seen[1]?.prompts.length === 1)
    check('echo respected', seen[0].prompts[0].echo === false && seen[0].prompts[1].echo === true)
    check('prompt carries resolved user + profile', seen[0].username === 'multi' && seen[0].profile === 'lab')
    check('only the password prompt is password-like', JSON.stringify(seen[0].passwordLike) === '[true,false]' && JSON.stringify(seen[1].passwordLike) === '[false]')
    await sleep(50)
    check('remembered password saved after success under the user', env.store['multi@127.0.0.1:2205'] === 'multi-pass', JSON.stringify(env.storeCalls))
    check('token never stored', !JSON.stringify(env.store).includes('123456'))
    check('responses never logged', !env.log.join('\n').includes('multi-pass') && !env.log.join('\n').includes('123456') && !env.messages.join('\n').includes('123456'))
    await s.destroy()
})

await scenario('lab-kbdmulti: saved password prefills a mixed round but does not auto-submit', async () => {
    const env = makeEnv({ stored: { 'multi@127.0.0.1:2205': 'multi-pass' } })
    const s = session(env, { port: 2205, user: 'multi', auth: 'keyboardInteractive' })
    const seen = []
    kiDriver(s, [[null, '123456'], ['yes']], seen)
    const e = await startExpectError(s)
    check('authenticated', e === null, e && formatSSHError(friendlyOf(e)))
    check('round 1 shown with the password prefilled', seen.length === 2 && seen[0].prefilled[0] === 'multi-pass' && seen[0].prefilled[1] === '')
    check('no delete', storeDeletes(env) === 0)
    await s.destroy()
})

await scenario('lab-kbdmulti: Cancel aborts cleanly', async () => {
    const env = makeEnv({ stored: { 'multi@127.0.0.1:2205': 'multi-pass' }, modal: async () => { throw new Error('a password modal must not open after Cancel') } })
    const s = session(env, { port: 2205, user: 'multi', auth: null })
    const seen = []
    kiDriver(s, [], seen, { cancelAt: 0 })
    const f = friendlyOf(await startExpectError(s))
    console.log('   ', formatSSHError(f))
    check('kind auth-cancelled', f.kind === 'auth-cancelled', f.kind)
    check('asked once, no further prompts', seen.length === 1 && env.modals.length === 0, `${seen.length} ${env.modals.length}`)
    check('stored password kept', storeDeletes(env) === 0 && env.store['multi@127.0.0.1:2205'] === 'multi-pass')
    check('not retryable', !f.retryable)
})

const totp = () => cp.execFileSync('python3', [W + '/test-env/totp.py']).toString().trim().split(/\s+/).pop()

await scenario('lab-totp: password round then code round', async () => {
    const env = makeEnv()
    const s = session(env, { port: 2204, user: 'totpuser', auth: 'keyboardInteractive' })
    const seen = []
    kiDriver(s, [['totp-pass'], () => [totp()]], seen, { remember: true })
    const e = await startExpectError(s)
    console.log('   ', JSON.stringify(seen.map(r => r.prompts)))
    check('authenticated', e === null, e && formatSSHError(friendlyOf(e)))
    check('two rounds of one prompt', seen.length === 2 && seen[0].prompts.length === 1 && seen[1].prompts.length === 1)
    check('code prompt is not password-like (no save offer)', seen[0].passwordLike[0] === true && seen[1].passwordLike[0] === false)
    await sleep(50)
    check('password saved, code not', env.store['totpuser@127.0.0.1:2204'] === 'totp-pass')
    await s.destroy()
})

await scenario('lab-totp: stored password answers round 1 silently, only the code is asked', async () => {
    const env = makeEnv({ stored: { 'totpuser@127.0.0.1:2204': 'totp-pass' } })
    const s = session(env, { port: 2204, user: 'totpuser', auth: 'keyboardInteractive' })
    const seen = []
    kiDriver(s, [() => [totp()]], seen)
    const e = await startExpectError(s)
    check('authenticated', e === null, e && formatSSHError(friendlyOf(e)))
    check('only the code round was shown', seen.length === 1 && /Verification code/.test(seen[0].prompts[0].p), JSON.stringify(seen.map(r => r.prompts)))
    check('stored password kept', storeDeletes(env) === 0)
    await s.destroy()
})

await scenario('lab-totp: wrong stored password is deleted, wrong code does not delete', async () => {
    const env = makeEnv({ stored: { 'totpuser@127.0.0.1:2204': 'wrong-stored' } })
    const s = session(env, { port: 2204, user: 'totpuser', auth: 'keyboardInteractive' })
    const seen = []
    kiDriver(s, [], seen, { cancelAt: 0 })
    const f = friendlyOf(await startExpectError(s))
    console.log('   ', formatSSHError(f), JSON.stringify(env.storeCalls.filter(c => c[0] !== 'load')))
    check('stored password deleted', storeDeletes(env) >= 1 && env.store['totpuser@127.0.0.1:2204'] === undefined)

    const env2 = makeEnv({ stored: { 'totpuser@127.0.0.1:2204': 'totp-pass' } })
    const s2 = session(env2, { port: 2204, user: 'totpuser', auth: 'keyboardInteractive' })
    const seen2 = []
    let n = 0
    s2.keyboardInteractivePrompt$.subscribe(prompt => {
        seen2.push(prompt.prompts.map(p => p.prompt))
        setTimeout(() => { if (n++ === 0) { prompt.responses[0] = '000000'; prompt.respond() } else { prompt.reject() } }, 20)
    })
    const f2 = friendlyOf(await startExpectError(s2))
    console.log('   ', formatSSHError(f2), JSON.stringify(seen2))
    check('correct stored password survives a wrong code', env2.store['totpuser@127.0.0.1:2204'] === 'totp-pass' && storeDeletes(env2) === 0, JSON.stringify(env2.storeCalls))
})

// --- 4. port forwards ---------------------------------------------------------------------------
const freePort = () => new Promise(r => { const x = net.createServer().listen(0, '127.0.0.1', () => { const p = x.address().port; x.close(() => r(p)) }) })
const readSome = (port, send) => new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1')
    let buf = Buffer.alloc(0)
    c.on('connect', () => { if (send) c.write(send) })
    c.on('data', d => { buf = Buffer.concat([buf, d]); if (buf.includes(10) || buf.length >= 2) resolve({ c, buf }) })
    c.on('error', reject)
    setTimeout(() => reject(new Error('readSome timeout')), 5000)
})
const fwd = (cfg, adHoc = true) => Object.assign(new ForwardedPort(), { description: '', targetAddress: '127.0.0.1', targetPort: 22, host: '127.0.0.1', ...cfg }, { adHoc })
async function keySession (env) {
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: [key('id_ed25519')] })
    await s.start()
    return s
}

await scenario('local forward: status, counters, stop closes connections, start again', async () => {
    const env = makeEnv()
    const s = await keySession(env)
    const port = await freePort()
    const fw = fwd({ type: 'Local', port })
    let changes = 0
    fw.stats.changed$.subscribe(() => changes++)
    await s.addPortForward(fw)
    check('listening', fw.stats.state === 'listening' && s.forwardedPorts.includes(fw))
    const { c, buf } = await readSome(port)
    check('got the SSH banner through the tunnel', buf.toString().startsWith('SSH-2.0'), buf.toString().trim())
    check('1 open connection, bytes received counted', fw.stats.connections === 1 && fw.stats.bytesReceived >= buf.length && fw.stats.bytesSent === 0, JSON.stringify([fw.stats.connections, fw.stats.bytesReceived, fw.stats.bytesSent]))
    c.write('SSH-2.0-probe\r\n')
    await sleep(300)
    check('bytes sent counted', fw.stats.bytesSent === 15, String(fw.stats.bytesSent))

    const closed = new Promise(r => c.on('close', r))
    await s.stopPortForward(fw)
    await Promise.race([closed, sleep(2000)])
    check('stop closed the existing connection', c.destroyed)
    check('stopped but still listed', fw.stats.state === 'stopped' && s.forwardedPorts.includes(fw) && fw.stats.connections === 0)
    const refused = await readSome(port).then(() => false, e => e.code === 'ECONNREFUSED')
    check('listener closed', refused)

    await s.startPortForward(fw)
    const again = await readSome(port)
    check('started again', fw.stats.state === 'listening' && again.buf.toString().startsWith('SSH-2.0'))
    again.c.destroy()
    await s.removePortForward(fw)
    check('removed', !s.forwardedPorts.includes(fw) && fw.stats.state === 'stopped')
    check('change notifications fired', changes > 5, String(changes))
    await s.destroy()
})

await scenario('local port in use: readable error on the row, retry works once free', async () => {
    const env = makeEnv()
    const s = await keySession(env)
    const blocker = net.createServer().listen(0, '127.0.0.1')
    await new Promise(r => blocker.on('listening', r))
    const port = blocker.address().port
    const fw = fwd({ type: 'Local', port })
    const err = await s.addPortForward(fw).then(() => null, e => e)
    console.log('   ', fw.stats.error)
    check('rejected', err !== null)
    check('row in error state and still listed', fw.stats.state === 'error' && s.forwardedPorts.includes(fw))
    check('readable message', fw.stats.error.startsWith(`Local port ${port} is already in use by another program.`), fw.stats.error)
    check('raw detail kept', /EADDRINUSE/.test(fw.stats.error))
    await new Promise(r => blocker.close(r))
    await s.startPortForward(fw)
    check('start after freeing the port works', fw.stats.state === 'listening' && fw.stats.error === null)
    await s.destroy()
    check('session end stops the forward', fw.stats.state === 'stopped')
})

await scenario('forward target refused does not break the forward', async () => {
    const env = makeEnv()
    const s = await keySession(env)
    const port = await freePort()
    const fw = fwd({ type: 'Local', port, targetPort: 1 })
    await s.addPortForward(fw)
    const result = await new Promise(r => { const c = net.connect(port, '127.0.0.1'); c.on('close', () => r('closed')); c.on('error', () => null); setTimeout(() => r('open'), 3000) })
    check('client connection closed', result === 'closed')
    check('still listening, nothing counted', fw.stats.state === 'listening' && fw.stats.connections === 0)
    console.log('   ', env.log.filter(l => /rejected the forwarded/.test(l)).join('\n'))
    await s.destroy()
})

await scenario('dynamic (SOCKS) forward counts traffic and stops', async () => {
    const env = makeEnv()
    const s = await keySession(env)
    const port = await freePort()
    const fw = fwd({ type: 'Dynamic', port })
    await s.addPortForward(fw)
    check('listening', fw.stats.state === 'listening')
    const c = net.connect(port, '127.0.0.1')
    const chunks = []
    c.on('data', d => chunks.push(d))
    await new Promise(r => c.on('connect', r))
    c.write(Buffer.from([5, 1, 0]))
    await sleep(200)
    c.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, 0, 22]))
    await sleep(800)
    const all = Buffer.concat(chunks)
    check('SOCKS handshake + SSH banner', all.includes(Buffer.from('SSH-2.0')), all.toString('latin1').slice(0, 40))
    check('counted', fw.stats.connections === 1 && fw.stats.bytesReceived > 10, JSON.stringify([fw.stats.connections, fw.stats.bytesReceived]))
    const closed = new Promise(r => c.on('close', r))
    await s.stopPortForward(fw)
    await Promise.race([closed, sleep(2000)])
    check('stop closed the SOCKS connection', c.destroyed && fw.stats.connections === 0)
    await s.destroy()
})

await scenario('remote forward: server-chosen port, counters, stop, denied port', async () => {
    const env = makeEnv()
    const s = await keySession(env)
    const local = net.createServer(x => { x.write('hello-from-local\n'); x.on('data', () => null); x.on('error', () => null) }).listen(0, '127.0.0.1')
    await new Promise(r => local.on('listening', r))
    const fw = fwd({ type: 'Remote', port: 0, targetPort: local.address().port })
    await s.addPortForward(fw)
    check('listening on a server-chosen port', fw.stats.state === 'listening' && fw.boundPort > 0, String(fw.boundPort))
    const ch = await s.openExecChannel(`bash -c 'exec 3<>/dev/tcp/127.0.0.1/${fw.boundPort}; echo ping >&3; head -n1 <&3; sleep 5'`)
    let out = ''
    ch.data$.subscribe(d => { out += Buffer.from(d).toString() })
    await sleep(1500)
    check('data came through', out.includes('hello-from-local'), out)
    check('counters: 1 connection, both directions', fw.stats.connections === 1 && fw.stats.bytesSent === 17 && fw.stats.bytesReceived === 5, JSON.stringify([fw.stats.connections, fw.stats.bytesSent, fw.stats.bytesReceived]))
    await s.stopPortForward(fw)
    await sleep(300)
    check('stopped, connections closed, kept in list', fw.stats.state === 'stopped' && fw.stats.connections === 0 && s.forwardedPorts.includes(fw))
    await s.startPortForward(fw)
    check('restart gets a port again', fw.stats.state === 'listening' && fw.boundPort > 0)

    const denied = fwd({ type: 'Remote', port: 22 })
    await s.addPortForward(denied).catch(() => null)
    console.log('   ', denied.stats.error)
    check('denied remote port is readable', denied.stats.state === 'error' && /The server refused to listen on 127.0.0.1:22/.test(denied.stats.error))
    await s.removePortForward(denied)
    check('removing a failed forward works', !s.forwardedPorts.includes(denied))
    local.close()
    await s.destroy()
})

await scenario('ad hoc forwards are restored after the connection is lost; profile forwards are not duplicated', async () => {
    const env = makeEnv()
    const profilePort = await freePort()
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: [key('id_ed25519')], forwardedPorts: [{ type: 'Local', host: '127.0.0.1', port: profilePort, targetAddress: '127.0.0.1', targetPort: 22, description: 'from profile' }] })
    await s.start()
    await sleep(100)
    const p1 = await freePort(), p2 = await freePort()
    const running = fwd({ type: 'Local', port: p1 })
    const stopped = fwd({ type: 'Local', port: p2 })
    await s.addPortForward(running)
    await s.addPortForward(stopped)
    await s.stopPortForward(stopped)
    check('3 forwards', s.forwardedPorts.length === 3)

    let destroyed = false
    s.willDestroy$.subscribe(() => { destroyed = true })
    // kill our own sshd from inside: the transport drops without a clean close
    const ch = await s.openExecChannel('kill -9 $PPID')
    for (let i = 0; i < 50 && !destroyed; i++) await sleep(100)
    check('session noticed the drop', destroyed && !s.open)
    check('flagged as connection lost', s.connectionLost === true)
    check('forwards stopped with the session', running.stats.state === 'stopped')

    const taken = s.takeRestorableForwards()
    check('only the two ad hoc forwards are restorable, with their run state', taken.length === 2 && taken[0].active === true && taken[1].active === false, JSON.stringify(taken))
    check('second take is empty (one tab restores)', s.takeRestorableForwards().length === 0)

    const s2 = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: [key('id_ed25519')], forwardedPorts: [{ type: 'Local', host: '127.0.0.1', port: profilePort, targetAddress: '127.0.0.1', targetPort: 22, description: 'from profile' }] })
    await s2.start()
    s2.restoreForwards(taken)
    await sleep(300)
    const states = s2.forwardedPorts.map(f => `${f.port}:${f.stats.state}:${f.adHoc}`)
    console.log('   ', states.join(' '))
    check('profile + 2 restored', s2.forwardedPorts.length === 3)
    check('running one listens again, stopped one stays stopped', s2.forwardedPorts.find(f => f.port === p1)?.stats.state === 'listening' && s2.forwardedPorts.find(f => f.port === p2)?.stats.state === 'stopped')
    const { c, buf } = await readSome(p1)
    check('restored forward carries traffic', buf.toString().startsWith('SSH-2.0'))
    c.destroy()
    s2.restoreForwards(taken)
    await sleep(100)
    check('restoring twice does not duplicate', s2.forwardedPorts.length === 3)
    await s2.destroy()
    check('clean local close is not a lost connection', s2.connectionLost === false)
})

await scenario('server drops during auth after too many attempts', async () => {
    let n = 0
    const env = makeEnv({ modal: async name => name === 'PromptModalComponent' ? { value: 'bad' + n++, remember: false } : null })
    // many password prompts: allAuthMethods only has one prompt-password, so use keys instead
    const s = session(env, { port: 2203, user: 'keyuser', auth: 'publicKey', privateKeys: Array(8).fill(key('id_jump')) })
    const f = friendlyOf(await startExpectError(s))
    console.log('   ', formatSSHError(f))
    check('failure is reported (auth-failed or connection-lost)', ['auth-failed', 'connection-lost'].includes(f.kind), f.kind)
})

// --- proxy command: it runs outside the native client --------------------------------------
await scenario('proxy command', async () => {
    const ssh = `ssh -F ${W}/test-env/ssh_config -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no`
    const jump = `-p 2201 -l jumper -i ${W}/test-env/keys/id_jump`
    const running = () => cp.execSync('ps -axo command').toString().split('\n').filter(x => x.startsWith('ssh -F') && x.includes(' -W ')).length
    fs.chmodSync(`${W}/test-env/keys/id_jump`, 0o600)
    fs.chmodSync(`${W}/test-env/keys/id_ed25519_passphrase`, 0o600)

    const good = makeEnv()
    const s1 = session(good, { host: 'target', port: 22, user: 'dev', auth: 'password', password: 'target-pass', proxyCommand: `${ssh} ${jump} -W target:22 127.0.0.1` })
    await s1.start()
    check('proxy command: connects and logs in', s1.open)
    await s1.destroy()
    await sleep(1500)
    check('proxy command: its process ends with the session', running() === 0, `${running()} left`)

    for (let i = 0; i < 8; i++) {
        const env = makeEnv()
        const t = Date.now()
        const s2 = session(env, { host: 'target', port: 22, user: 'dev', proxyCommand: `${ssh} -o IdentityAgent=none -p 2203 -l keyuser -i ${W}/test-env/keys/id_ed25519_passphrase -W target:22 127.0.0.1` })
        const error = await s2.start().then(() => null, e => describeSSHError(e))
        check('proxy command: a key with a passphrase fails at once and says why', error?.kind === 'config' && /ssh-add/.test(error.hint) && Date.now() - t < 5000, `${Date.now() - t} ms, ${error?.message}`)
        if (i === 0) {
            console.log(env.messages.join('\n'))
        }
        await s2.destroy()
    }
    // lab-password accepts passwords: a key that cannot be used must not turn into failed logins
    const since = new Date().toISOString()
    const s4 = session(makeEnv(), { host: 'target', port: 22, user: 'dev', proxyCommand: `${ssh} -o IdentityAgent=none -p 2202 -l test -i ${W}/test-env/keys/id_ed25519_passphrase -W target:22 127.0.0.1` })
    await s4.start().catch(() => null)
    await s4.destroy()
    await sleep(1000)
    const sshd = cp.spawnSync('docker', ['logs', '--since', since, 'test-env-password-1'], { encoding: 'utf8' })
    const seen = sshd.stdout + sshd.stderr
    check('proxy command: no failed passwords on the server', /preauth/.test(seen) && !/Failed password/.test(seen), seen.trim())

    const env = makeEnv()
    const s3 = session(env, { host: 'target', port: 22, user: 'dev', readyTimeout: 1500, proxyCommand: `${ssh} ${jump} -W 10.255.255.1:22 127.0.0.1` })
    const error = await s3.start().then(() => null, e => describeSSHError(e))
    check('proxy command: a silent target times out', error?.kind === 'timeout', error?.hint)
    await s3.destroy()
    await sleep(1500)
    check('proxy command: nothing is left after a timeout', running() === 0, `${running()} left`)
})

console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
