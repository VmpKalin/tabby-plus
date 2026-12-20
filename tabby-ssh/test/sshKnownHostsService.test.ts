import assert from 'node:assert/strict'
import * as fs from 'node:fs'
import { createRequire } from 'node:module'
import * as os from 'node:os'
import * as path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import * as decisionCache from '../src/knownHosts/decisionCache.ts'
import * as knownHostsFormat from '../src/knownHosts/knownHostsFormat.ts'
import * as knownHostsStore from '../src/knownHosts/knownHostsStore.ts'

// SSHKnownHostsService carries an Angular decorator and imports the application, so (as in
// sshMultiplexer.test.ts) its source is transpiled and evaluated with stubs for everything that is
// not the trust decision. The known_hosts modules it uses are the real ones, on a temp directory.
const require = createRequire(import.meta.url)
const source = fs.readFileSync(new URL('../src/services/sshKnownHosts.service.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, experimentalDecorators: true,
} }).outputText
// Only their identity matters here
function SettingsTabComponent (): void { /* stub */ }
function HostKeyPromptModalComponent (): void { /* stub */ }
const stubs: Record<string, unknown> = {
    '@angular/core': { Injectable: () => (value: any) => value },
    '@biesbjerg/ngx-translate-extract-marker': { marker: (text: string) => text },
    '@ng-bootstrap/ng-bootstrap': {},
    'tabby-core': {},
    'tabby-settings': { SettingsTabComponent },
    '../components/hostKeyPromptModal.component': { HostKeyPromptModalComponent },
    '../knownHosts/decisionCache': decisionCache,
    '../knownHosts/knownHostsFormat': knownHostsFormat,
    '../knownHosts/knownHostsStore': knownHostsStore,
}
const serviceModule: { exports: any } = { exports: {} }
// eslint-disable-next-line @typescript-eslint/no-implied-eval
new Function('require', 'module', 'exports', compiled)((name: string) => stubs[name] ?? require(name), serviceModule, serviceModule.exports)
const { SSHKnownHostsService } = serviceModule.exports

const HOSTKEYS = fileURLToPath(new URL('../../test-env/hostkeys/', import.meta.url))
function labKey (name: string): string {
    return fs.readFileSync(path.join(HOSTKEYS, `${name}.pub`), 'utf8').split(' ').slice(0, 2).join(' ')
}
const blobOf = (key: string) => Buffer.from(key.split(' ')[1], 'base64')
const KEYONLY = labKey('keyonly')
const ROTATED = labKey('keyonly_rotated')
// Public half of a key generated once with `ssh-keygen -t ecdsa`
const ECDSA = 'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBOmvx/+nylwoDmca3JETRyJHv1micTngaJIPQQSUteTwIvQaMIYqL8t+gCmRCaQoQILVLY/9kgEtvb7dfPjMN3s='

type Answer = 'save'|'once'|'cancel'|'settings'

function setup (options: { verifyHostKeys?: boolean, content?: string|null, onPrompt?: (file: string) => Answer|Promise<Answer> } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tabby-known-hosts-service-'))
    const file = path.join(dir, 'known_hosts')
    if (options.content != null) {
        fs.writeFileSync(file, options.content, { mode: 0o600 })
    }
    const prompts: any[] = []
    const notifications: string[] = []
    const service = new SSHKnownHostsService(
        { store: { ssh: { verifyHostKeys: options.verifyHostKeys ?? true, knownHostsFile: file, knownHosts: [], hashKnownHosts: false } } },
        {
            open: () => {
                const componentInstance: any = {}
                prompts.push(componentInstance)
                // After the caller has filled in the dialog's inputs
                const result = Promise.resolve().then(() => options.onPrompt?.(file) ?? 'cancel')
                return { componentInstance, result }
            },
        },
        { tabs: [], openNewTabRaw: () => null, selectTab: () => null },
        { error: (title: string) => notifications.push(title) },
        { instant: (text: string) => text },
    )
    // Never the real system-wide file of the machine the tests run on
    Object.defineProperty(service, 'systemFilePath', { get: () => path.join(dir, 'no-system-file') })
    const read = () => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    return { service, file, dir, prompts, notifications, read }
}

const errors = (verdict: any): string => verdict.messages.filter((x: any) => x.level === 'error').map((x: any) => x.text).join('\n')

describe('host key verdict', () => {
    it('saves the key of an unknown host when the user accepts it', async () => {
        const t = setup({ onPrompt: () => 'save' })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, true)
        assert.equal(verdict.changedKeyUnverified, false)
        assert.equal(t.prompts.length, 1)
        assert.equal(t.prompts[0].check.status, 'unknown')
        assert.equal(t.read(), `example.com ${KEYONLY}\n`)
    })

    it('rejects when the prompt is cancelled', async () => {
        const t = setup({ onPrompt: () => 'cancel' })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, false)
        assert.equal(t.read(), null)
    })

    it('still asks about a new key type when the server has no key of the pinned type', async () => {
        const t = setup({ content: `example.com ${ECDSA}\n`, onPrompt: () => 'cancel' })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, false)
        assert.equal(t.prompts[0].check.status, 'new-key-type')
        assert.deepEqual(await t.service.knownKeyTypes('example.com', 22), ['ecdsa-sha2-nistp256'])
    })

    for (const answer of ['save', 'once'] as const) {
        it(`refuses "${answer}" when another key was recorded for the host while the prompt was open`, async () => {
            const t = setup({
                onPrompt: file => {
                    fs.writeFileSync(file, `example.com ${ROTATED}\n`)
                    return answer
                },
            })
            const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
            assert.equal(verdict.accepted, false)
            assert.match(errors(verdict), /Connection blocked/)
            assert.equal(t.read(), `example.com ${ROTATED}\n`)
            // and the refusal is not remembered as an acceptance for the tab's second attempt
            const again = await t.service.verify('example.com', 22, blobOf(KEYONLY))
            assert.equal(again.accepted, false)
        })

        it(`refuses "${answer}" when the key was revoked while the prompt was open`, async () => {
            const t = setup({
                onPrompt: file => {
                    fs.writeFileSync(file, `@revoked example.com ${KEYONLY}\n`)
                    return answer
                },
            })
            const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
            assert.equal(verdict.accepted, false)
            assert.equal(t.read(), `@revoked example.com ${KEYONLY}\n`)
        })

        it(`refuses "${answer}" when the known hosts file became unreadable while the prompt was open`, async () => {
            const t = setup({
                onPrompt: file => {
                    fs.mkdirSync(file)
                    return answer
                },
            })
            const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
            assert.equal(verdict.accepted, false)
            assert.match(errors(verdict), /Could not read the known hosts file/)
        })
    }

    it('accepts without a second line when the same key was recorded while the prompt was open', async () => {
        const t = setup({
            onPrompt: file => {
                fs.writeFileSync(file, `example.com ${KEYONLY}\n`)
                return 'save'
            },
        })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, true)
        assert.equal(t.read(), `example.com ${KEYONLY}\n`)
    })

    it('does not accept when saving fails because a different key is on record', async () => {
        const t = setup({ onPrompt: () => 'save' })
        // The other key lands between the check after the prompt and the write
        const realCheck = t.service.check.bind(t.service)
        let checks = 0
        t.service.check = async (...args: any[]) => {
            const result = await realCheck(...args)
            if (++checks === 2) {
                fs.writeFileSync(t.file, `example.com ${ROTATED}\n`)
            }
            return result
        }
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(checks, 2)
        assert.equal(verdict.accepted, false)
        assert.match(errors(verdict), /Connection blocked/)
        assert.equal(t.read(), `example.com ${ROTATED}\n`)
        assert.deepEqual(t.notifications, [])
    })

    it('add() refuses to record a second key for a host', async () => {
        const t = setup({ content: `example.com ${ROTATED}\n` })
        await assert.rejects(t.service.add('example.com', 22, blobOf(KEYONLY)), knownHostsFormat.HostKeyConflictError)
        assert.equal(t.read(), `example.com ${ROTATED}\n`)
    })

    it('blocks a changed key and offers nothing to accept', async () => {
        const t = setup({ content: `example.com ${ROTATED}\n`, onPrompt: () => 'save' })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, false)
        assert.equal(verdict.changedKeyUnverified, false)
        assert.equal(t.prompts[0].check.status, 'changed')
        assert.equal(t.read(), `example.com ${ROTATED}\n`)
    })

    it('fails closed when the user file exists but cannot be read', async () => {
        const t = setup()
        fs.mkdirSync(t.file)
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, false)
        assert.match(errors(verdict), /Could not read the known hosts file/)
        assert.equal(t.prompts.length, 0, 'the host is not presented as unknown')
        await assert.rejects(t.service.knownKeyTypes('example.com', 22))
    })
})

describe('host key verdict with verification switched off', () => {
    it('marks a changed key, so the session sends nothing stored', async () => {
        const t = setup({ verifyHostKeys: false, content: `example.com ${ROTATED}\n` })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, true)
        assert.equal(verdict.changedKeyUnverified, true)
        assert.match(errors(verdict), /CHANGED/)
        assert.equal(t.prompts.length, 0)
        assert.equal(t.read(), `example.com ${ROTATED}\n`)
    })

    it('does not mark a matching or an unknown key', async () => {
        const known = setup({ verifyHostKeys: false, content: `example.com ${KEYONLY}\n` })
        assert.deepEqual(await known.service.verify('example.com', 22, blobOf(KEYONLY)), { accepted: true, changedKeyUnverified: false, messages: [] })
        const unknown = setup({ verifyHostKeys: false })
        assert.deepEqual(await unknown.service.verify('example.com', 22, blobOf(KEYONLY)), { accepted: true, changedKeyUnverified: false, messages: [] })
    })

    it('still blocks a revoked key', async () => {
        const t = setup({ verifyHostKeys: false, content: `@revoked example.com ${KEYONLY}\n` })
        const verdict = await t.service.verify('example.com', 22, blobOf(KEYONLY))
        assert.equal(verdict.accepted, false)
        assert.equal(verdict.changedKeyUnverified, false)
    })
})
