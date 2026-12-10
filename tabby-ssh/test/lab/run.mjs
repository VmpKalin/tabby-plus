// Headless checks against the SSH lab in test-env/ (must be running, see test-env/README.md).
//
// Loads the real session code (ssh.ts, forwards.ts, socketChannel.ts) and the real connectable
// tab logic with stand-ins for the Angular / tabby-core services around them, under Electron's
// Node ABI so that the native russh module loads. No window is opened. From the repository root:
//
//   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron tabby-ssh/test/lab/run.mjs session-scenarios.mjs
//   ELECTRON_RUN_AS_NODE=1 node_modules/.bin/electron tabby-ssh/test/lab/run.mjs tab-scenarios.mjs
//
// Not part of `yarn test:ssh-term`: it needs the lab containers and Electron.
import * as nodeModule from 'node:module'
import { readFileSync, statSync } from 'node:fs'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const W = process.env.WORKTREE ?? fileURLToPath(new URL('../../..', import.meta.url)).replace(/[\\/]$/, '')
const require = createRequire(W + '/package.json')
const ts = require('typescript')

const STUBS = {
    'tabby-core': `
        export class ConfigService {}
        export class FileProvidersService {}
        export class NotificationsService {}
        export class PromptModalComponent {}
        export class LogService {}
        export class Logger {}
        export class TranslateService {}
        export class HostAppService {}
        export class ProfilesService {}
        export const Platform = { Linux: 'Linux', macOS: 'macOS', Windows: 'Windows', Web: 'Web' }
    `,
    '@ng-bootstrap/ng-bootstrap': 'export class NgbModal {}',
    'mz/fs': "export * from 'node:fs/promises'",
    '@angular/core': 'export class Injector {}; export const Component = () => () => undefined; export const Injectable = () => () => undefined',
    'stub:baseTab': `
        // Mirrors the parts of BaseTerminalTabComponent that the connectable tab builds on.
        export class BaseTerminalTabComponent {
            constructor () {
                this.written = []; this.fed = []; this.destroyed = false; this.session = null; this.explicitlyTerminated = false
                this.frontend = { resetTerminalModes () {}, clear () {}, saveState () {} }
                this.translate = { instant: (s, p = {}) => s.replace(/\\{(\\w+)\\}/g, (_, k) => p[k]) }
                this.logger = { warn () {}, error () {}, info () {}, debug () {} }
                this.log = { create: () => this.logger }
            }
            ngOnInit () {}
            onFrontendReady () {}
            ngOnDestroy () {}
            async write (d) { if (!this.frontend) { throw new Error('Frontend not ready') } this.written.push(d) }
            sendInput (d) { this.session?.feedFromTerminal(Buffer.from(d)) }
            setSession (s) { this.session = s }
            // handlers are only attached to the current session
            fireSessionClosed (s) { if (this.session === s && this.shouldTabBeDestroyedOnSessionClose()) { this.destroy() } }
            fireSessionDestroyed (s) { if (this.session === s) { this.onSessionDestroyed() } }
            shouldTabBeDestroyedOnSessionClose () { const b = this.profile.behaviorOnSessionEnd; return b === 'close' || b === 'auto' && this.isSessionExplicitlyTerminated() }
            isSessionExplicitlyTerminated () { return this.explicitlyTerminated }
            onSessionDestroyed () { this.setSession(null) }
            async destroy () { this.frontend = undefined; this.destroyed = true; if (this.session?.open) { await this.session.destroy() } }
        }
    `,
    '@biesbjerg/ngx-translate-extract-marker': 'export const marker = x => x',
    'stub:hostKeyPromptModal': 'export class HostKeyPromptModalComponent {}',
    'stub:passwordStorage': 'export class PasswordStorageService {}',
    'stub:knownHosts': 'export class SSHKnownHostsService {}',
    'stub:sftp': 'export class SFTPSession {}',
    'stub:x11': 'export class X11Socket {}',
    'stub:api': `
        export * from '${pathToFileURL(W + '/tabby-ssh/src/api/interfaces.ts').href}'
        export class AutoPrivateKeyLocator {}
    `,
}
const RELATIVE = [
    [/components\/hostKeyPromptModal\.component$/, 'stub:hostKeyPromptModal'],
    [/services\/passwordStorage\.service$/, 'stub:passwordStorage'],
    [/services\/sshKnownHosts\.service$/, 'stub:knownHosts'],
    [/\.\/sftp$/, 'stub:sftp'],
    [/\.\/x11$/, 'stub:x11'],
    [/^\.\.?\/api$/, 'stub:api'],
]

function isFile (url) {
    try { return statSync(fileURLToPath(url)).isFile() } catch { return false }
}

const hooks = {
    resolve (specifier, context, nextResolve) {
        if (STUBS[specifier]) {
            return { url: 'harness-stub:' + specifier, shortCircuit: true }
        }
        if (specifier === 'russh') {
            return { url: pathToFileURL(W + '/app/node_modules/russh/lib/index.js').href, shortCircuit: true }
        }
        if (specifier === './baseTerminalTab.component' && context.parentURL?.includes('/tabby-terminal/src/api/')) {
            return { url: 'harness-stub:stub:baseTab', shortCircuit: true }
        }
        if (context.parentURL?.includes('/tabby-ssh/src/')) {
            for (const [re, stub] of RELATIVE) {
                if (re.test(specifier)) {
                    return { url: 'harness-stub:' + stub, shortCircuit: true }
                }
            }
        }
        if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]s$/.test(specifier) && context.parentURL?.endsWith('.ts')) {
            for (const candidate of [`${specifier}.ts`, `${specifier}/index.ts`]) {
                const url = new URL(candidate, context.parentURL).href
                if (isFile(url)) {
                    return { url, shortCircuit: true }
                }
            }
        }
        try {
            return nextResolve(specifier, context)
        } catch (e) {
            for (const base of [W + '/app/package.json', W + '/tabby-ssh/package.json', W + '/tabby-core/package.json']) {
                try {
                    return { url: pathToFileURL(createRequire(base).resolve(specifier)).href, shortCircuit: true }
                } catch { }
            }
            throw e
        }
    },
    load (url, context, nextLoad) {
        if (url.startsWith('harness-stub:')) {
            return { format: 'module', source: STUBS[url.slice('harness-stub:'.length)], shortCircuit: true }
        }
        if (url.startsWith('file:') && url.endsWith('.ts') && !url.includes('/node_modules/')) {
            const fileName = fileURLToPath(url)
            const { outputText } = ts.transpileModule(readFileSync(fileName, 'utf8'), {
                fileName,
                compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020, esModuleInterop: true, experimentalDecorators: true },
            })
            return { format: 'module', source: outputText, shortCircuit: true }
        }
        return nextLoad(url, context)
    },
}
nodeModule.registerHooks(hooks)
process.env.WORKTREE = W
await import(new URL(process.argv[2] ?? 'session-scenarios.mjs', import.meta.url).href)
