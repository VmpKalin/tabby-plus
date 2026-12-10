// Drives the real ConnectableTerminalTabComponent (tabby-terminal) on top of a minimal stand-in
// for BaseTerminalTabComponent, with scripted sessions.
import { pathToFileURL } from 'node:url'
const W = process.env.WORKTREE
const { ConnectableTerminalTabComponent } = await import(pathToFileURL(W + '/tabby-terminal/src/api/connectableTerminalTab.component.ts').href)

const sleep = ms => new Promise(r => setTimeout(r, ms))
let failures = 0
function check (name, cond, extra = '') {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  -- ' + extra : ''}`)
    if (!cond) failures++
}
const strip = s => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '')

class FakeSession {
    open = false
    destroyCalls = 0
    constructor (tab) { this.tab = tab }
    async destroy () {
        this.destroyCalls++
        if (this.open) {
            this.open = false
            this.tab.fireSessionClosed(this)
            this.tab.fireSessionDestroyed(this)
        }
    }
    releaseInitialDataBuffer () {}
    feedFromTerminal (d) { this.tab.fed.push(d.toString()) }
}

class Tab extends ConnectableTerminalTabComponent {
    attempts = 0
    plan = []            // per attempt: 'ok' | 'fail' | 'fail-fatal' | 'flash'
    lostUnexpectedly = true
    policy = { auto: true, baseDelayMs: 40, maxDelayMs: 200, maxAttempts: 0, jitter: 0, stableAfterMs: 100000 }
    attemptTimes = []
    async initializeSession () {
        await super.initializeSession()
        const outcome = this.plan[this.attempts++] ?? 'ok'
        this.attemptTimes.push(Date.now())
        await sleep(5)
        if (outcome === 'fail' || outcome === 'fail-fatal') {
            this.lastConnectFailure = { retryable: outcome === 'fail' }
            if (this.frontend) { this.write('X error\r\n') }
            return
        }
        const s = new FakeSession(this)
        s.open = true
        this.setSession(s)
        if (outcome === 'flash') {
            await s.destroy()
        }
    }
    getReconnectPolicy () { return { ...this.policy, auto: this.policy.auto && this.profile.behaviorOnSessionEnd === 'reconnect' } }
    wasSessionLostUnexpectedly () { return this.lostUnexpectedly }
    getReconnectTargetName () { return 'host1' }
    // what a dropped connection looks like from the tab
    drop () { const s = this.session; s.open = false; this.fireSessionClosed(s); this.fireSessionDestroyed(s) }
    get lastLine () { return strip(this.written.join('')).split(/\r\n|\r/).filter(x => x).pop() ?? '' }
    get status () { return this['disconnectStatus'] }
}

function makeTab (behavior = 'reconnect', plan = []) {
    const injector = { get: () => ({ refreshConfigProxyForProfile: p => p }) }
    const tab = new Tab(injector)
    tab.profile = { type: 'ssh', name: 'P', behaviorOnSessionEnd: behavior }
    tab.plan = plan
    tab.ngOnInit()
    tab.onFrontendReady()
    return tab
}
async function scenario (name, fn) {
    console.log(`\n=== ${name}`)
    try { await fn() } catch (e) { failures++; console.log('FAIL  threw', e.stack) }
}

await scenario('failed initial connect ends in "press R to retry", without automatic retries', async () => {
    const tab = makeTab('reconnect', ['fail', 'ok'])
    await sleep(60)
    console.log('   ', tab.lastLine)
    check('visible retry prompt', /Could not connect to host1 — press R to retry/.test(tab.lastLine))
    await sleep(200)
    check('no automatic attempt', tab.attempts === 1)
    tab.sendInput('x'); tab.sendInput('\x1b[A'); tab.sendInput('\x1b[I')
    await sleep(20)
    check('other keys do nothing', tab.attempts === 1 && tab.fed.length === 0)
    tab.sendInput('R')
    await sleep(40)
    check('R retries and connects', tab.attempts === 2 && tab.session?.open === true && tab.status === null)
    tab.sendInput('ls\r')
    check('input flows to the session again', tab.fed.join('') === 'ls\r')
    await tab.destroy()
})

await scenario('lost connection: backoff, failed attempts keep the state visible, then success', async () => {
    const tab = makeTab('reconnect', ['ok', 'fail', 'fail', 'ok'])
    await sleep(30)
    check('connected', tab.session?.open === true)
    const t0 = Date.now()
    tab.drop()
    console.log('   ', tab.lastLine)
    check('status line with countdown and attempt 1', /Disconnected from host1 at .* — reconnecting in \d+ s \(attempt 1\)\. Press R to reconnect now, Ctrl\+C to cancel/.test(tab.lastLine), tab.lastLine)
    await sleep(75)
    check('attempt 1 ran and failed, attempt 2 scheduled', tab.attempts === 2 && tab.status?.attempt === 2 && tab.status.retryAt !== null, JSON.stringify(tab.status))
    check('still says when the connection was lost', /Disconnected from host1 at/.test(tab.lastLine) && /attempt 2/.test(tab.lastLine), tab.lastLine)
    await sleep(400)
    const gaps = tab.attemptTimes.slice(1).map((t, i) => t - (i === 0 ? t0 : tab.attemptTimes[i]))
    console.log('    delays before attempts (ms):', gaps.join(', '))
    check('reconnected on the 3rd attempt', tab.attempts === 4 && tab.session?.open === true && tab.status === null)
    check('delays grow: ~40, ~80, ~160', gaps[0] >= 35 && gaps[0] < 75 && gaps[1] >= 75 && gaps[1] < 130 && gaps[2] >= 150 && gaps[2] < 230, gaps.join(','))
    await sleep(300)
    check('no attempts after success', tab.attempts === 4)
    // short-lived connection: the schedule continues instead of restarting at the base delay
    tab.drop()
    check('a quick second drop continues the backoff (attempt 4)', tab.status?.attempt === 4, JSON.stringify(tab.status))
    await tab.destroy()
})

await scenario('Ctrl+C cancels automatic retries; R still reconnects', async () => {
    const tab = makeTab('reconnect', ['ok', 'ok'])
    await sleep(30)
    tab.drop()
    tab.sendInput('\x03')
    console.log('   ', tab.lastLine)
    check('manual prompt', /Disconnected from host1 at .* — press R to reconnect$/.test(tab.lastLine), tab.lastLine)
    await sleep(200)
    check('no attempt after cancel', tab.attempts === 1)
    tab.sendInput('\r')
    await sleep(40)
    check('Enter reconnects', tab.attempts === 2 && tab.session?.open === true)
    await tab.destroy()

    const tab2 = makeTab('reconnect', ['ok'])
    await sleep(30)
    tab2.drop()
    tab2.sendInput('\x1b')
    await sleep(120)
    check('Esc cancels too', tab2.attempts === 1 && tab2.status?.retryAt === null)
    await tab2.destroy()
})

await scenario('R during the countdown reconnects immediately and keeps retrying on failure', async () => {
    const tab = makeTab('reconnect', ['ok', 'fail', 'ok'])
    tab.policy.baseDelayMs = 150
    tab.policy.maxDelayMs = 150
    await sleep(30)
    tab.drop()
    tab.sendInput('r')
    await sleep(40)
    check('immediate attempt', tab.attempts === 2)
    check('its failure scheduled the next one', tab.status?.retryAt !== null && tab.status.attempt === 2, JSON.stringify(tab.status))
    await sleep(250)
    check('then connected', tab.attempts === 3 && tab.session?.open === true)
    await tab.destroy()
})

await scenario('a failure only the user can fix stops the automatic retries', async () => {
    const tab = makeTab('reconnect', ['ok', 'fail-fatal'])
    await sleep(30)
    tab.drop()
    await sleep(120)
    console.log('   ', tab.lastLine)
    check('one attempt, then manual', tab.attempts === 2 && tab.status?.retryAt === null && /press R to reconnect$/.test(tab.lastLine), tab.lastLine)
    await sleep(300)
    check('no more attempts', tab.attempts === 2)
    await tab.destroy()
})

await scenario('gives up after maxAttempts', async () => {
    const tab = makeTab('reconnect', ['ok', 'fail', 'fail', 'fail'])
    tab.policy.maxAttempts = 2
    await sleep(30)
    tab.drop()
    await sleep(400)
    console.log('   ', tab.lastLine)
    check('2 automatic attempts only', tab.attempts === 3, String(tab.attempts))
    check('says it gave up', /gave up after 2 attempts\. Press R to reconnect/.test(tab.lastLine), tab.lastLine)
    await tab.destroy()
})

await scenario('a clean session end is not reconnected automatically', async () => {
    const tab = makeTab('reconnect', ['ok'])
    await sleep(30)
    tab.lostUnexpectedly = false
    tab.drop()
    console.log('   ', tab.lastLine)
    check('ended, manual prompt', /Session on host1 ended at .* — press R to reconnect$/.test(tab.lastLine), tab.lastLine)
    await sleep(200)
    check('no attempt', tab.attempts === 1 && !tab.destroyed)
    await tab.destroy()
})

await scenario('behaviour "auto": lost connection shows the manual prompt (no opt-in), clean exit closes the tab', async () => {
    const tab = makeTab('auto', ['ok'])
    await sleep(30)
    tab.drop()
    check('manual prompt, tab kept', /Disconnected from host1 at .* — press R to reconnect$/.test(tab.lastLine) && !tab.destroyed, tab.lastLine)
    await sleep(150)
    check('no automatic attempt', tab.attempts === 1)
    await tab.destroy()

    const tab2 = makeTab('auto', ['ok'])
    await sleep(30)
    tab2.explicitlyTerminated = true
    tab2.drop()
    check('tab closed on explicit exit', tab2.destroyed === true && tab2.status === null)
})

await scenario('closing the tab during the countdown cancels the timer', async () => {
    const tab = makeTab('reconnect', ['ok', 'ok'])
    await sleep(30)
    tab.drop()
    await tab.destroy()
    tab.ngOnDestroy()
    await sleep(200)
    check('no attempt after the tab is gone', tab.attempts === 1)
})

await scenario('closing the tab while connecting does not leave a prompt or timer', async () => {
    const tab = makeTab('reconnect', ['fail'])
    await tab.destroy()
    await sleep(100)
    check('no status after destroy', tab.status === null && tab.attempts === 1)
})

await scenario('toolbar Reconnect while connected: one new session, tab stays, no disconnect prompt', async () => {
    for (const behavior of ['reconnect', 'close', 'auto']) {
        const tab = makeTab(behavior, ['ok', 'ok'])
        await sleep(30)
        const first = tab.session
        const before = tab.written.length
        await tab.reconnect()
        await sleep(100)
        check(`[${behavior}] exactly one new attempt, new session open, tab alive`, tab.attempts === 2 && tab.session !== first && tab.session?.open === true && !tab.destroyed && first.destroyCalls === 1, `${tab.attempts} ${tab.destroyed}`)
        check(`[${behavior}] no disconnected prompt written`, !/Disconnected|ended at/.test(strip(tab.written.slice(before).join(''))))
        await tab.destroy()
    }
})

await scenario('double R / R + timer do not run two attempts at once', async () => {
    const tab = makeTab('reconnect', ['fail', 'ok', 'ok', 'ok'])
    await sleep(40)
    tab.sendInput('r'); tab.sendInput('r'); tab.reconnect()
    await sleep(60)
    check('one attempt', tab.attempts === 2, String(tab.attempts))
    await tab.destroy()
})

await scenario('Disconnect by hand: manual prompt, never automatic', async () => {
    const tab = makeTab('reconnect', ['ok', 'ok'])
    await sleep(30)
    await tab.disconnect()
    console.log('   ', tab.lastLine)
    check('prompt', /Disconnected from host1 at .* — press R to reconnect$/.test(tab.lastLine) && !tab.destroyed, tab.lastLine)
    await sleep(150)
    check('no automatic attempt', tab.attempts === 1)
    await tab.destroy()
})

await scenario('a session that opens and ends before connecting finished is handled once', async () => {
    const tab = makeTab('reconnect', ['flash', 'flash', 'ok'])
    await sleep(30)
    check('treated as a lost session with a retry scheduled', tab.status?.cause === 'lost' && tab.status.attempt === 1, JSON.stringify(tab.status))
    await sleep(400)
    check('no tight loop: attempts follow the backoff and then connect', tab.attempts === 3 && tab.session?.open === true, String(tab.attempts))
    const gaps = tab.attemptTimes.slice(1).map((t, i) => t - tab.attemptTimes[i])
    check('second wait is longer than the first', gaps[1] > gaps[0] + 20, gaps.join(','))
    await tab.destroy()
})

await scenario('countdown redraws in place', async () => {
    const tab = makeTab('reconnect', ['ok', 'ok'])
    tab.policy.baseDelayMs = 2300
    tab.policy.maxDelayMs = 5000
    await sleep(30)
    const before = tab.written.length
    tab.drop()
    await sleep(2150)
    const writes = tab.written.slice(before)
    console.log('   ', JSON.stringify(writes.map(strip)))
    check('first write starts a new line, later ones clear and rewrite it', writes[0].startsWith('\r\n') && writes.length >= 3 && writes.slice(1).every(w => w.startsWith('\r\x1b[2K')))
    check('autowrap is off while the line is written', writes.every(w => w.includes('\x1b[?7l') && w.endsWith('\x1b[?7h')))
    check('countdown decreases', /in 3 s/.test(strip(writes[0])) && /in 1 s/.test(strip(writes[writes.length - 1])), strip(writes[writes.length - 1]))
    await tab.destroy()
})

console.log(`\n${failures === 0 ? 'ALL PASSED' : failures + ' FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
