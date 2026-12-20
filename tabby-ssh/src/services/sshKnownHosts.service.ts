import * as os from 'os'
import { Injectable } from '@angular/core'
import { marker as _ } from '@biesbjerg/ngx-translate-extract-marker'
import { NgbModal } from '@ng-bootstrap/ng-bootstrap'
import { AppService, ConfigService, NotificationsService, TranslateService } from 'tabby-core'
import { SettingsTabComponent } from 'tabby-settings'
import { HostKeyPromptModalComponent, HostKeyPromptResult } from '../components/hostKeyPromptModal.component'
import { HostKeyDecisionCache } from '../knownHosts/decisionCache'
import {
    HostKeyCheckResult,
    HostKeyConflictError,
    KnownHostsMarker,
    KnownHostsSource,
    LegacyKnownHost,
    checkHostKey,
    fingerprintSHA256,
    formatKnownHostsLine,
    knownHostKeyTypes,
    knownHostsHostToken,
    legacyDigestToFingerprint,
    lineMatchesHostToken,
    parseKnownHosts,
    removeLines,
    textToAppend,
} from '../knownHosts/knownHostsFormat'
import {
    appendToKnownHostsFile,
    readKnownHostsFile,
    resolveUserKnownHostsPath,
    rewriteKnownHostsFile,
    systemKnownHostsPath,
} from '../knownHosts/knownHostsStore'

export interface HostKeyVerdict {
    accepted: boolean
    /**
     * Accepted only because verification is switched off, although the key is not the one on
     * record: the session must not hand over anything stored (saved password, agent forwarding).
     */
    changedKeyUnverified: boolean
    /** lines for the terminal, so the reason is visible after the dialog is gone */
    messages: { level: 'info'|'error', text: string }[]
}

/** One row of the "Known hosts" list in Settings -> SSH */
export interface KnownHostListItem {
    /** file path, or null for an entry of the legacy store in Tabby's config */
    file: string|null
    lineNumber: number
    raw: string
    /** host patterns as written; empty for hashed entries */
    hosts: string
    hashed: boolean
    marker: KnownHostsMarker|null
    keyType: string
    fingerprint: string
    comment: string
    /** entries of the system-wide file cannot be removed from here */
    removable: boolean
    matchesHost: (host: string) => boolean
}

/** What a search like `host`, `host:2222` or `[host]:2222` could be listed as */
function hostTokensForQuery (query: string): string[] {
    const text = query.trim().toLowerCase()
    const tokens = [knownHostsHostToken(text, 22)]
    const withPort = /^\[?([^\]]+?)\]?:(\d{1,5})$/.exec(text)
    if (withPort) {
        tokens.push(knownHostsHostToken(withPort[1], parseInt(withPort[2], 10)))
    }
    return tokens
}

/**
 * Host key trust store.
 *
 * Source of truth is the OpenSSH known_hosts file (`~/.ssh/known_hosts`, or `ssh.knownHostsFile`),
 * plus the system-wide file, read-only. Keys that upstream Tabby stored in `ssh.knownHosts` in
 * config.yaml are still honoured, read-only, so existing users are not asked again; nothing new is
 * ever written there.
 */
@Injectable({ providedIn: 'root' })
export class SSHKnownHostsService {
    private decisions = new HostKeyDecisionCache(20000)
    private pendingPrompts = new Map<string, Promise<HostKeyPromptResult>>()

    constructor (
        private config: ConfigService,
        private ngbModal: NgbModal,
        private app: AppService,
        private notifications: NotificationsService,
        private translate: TranslateService,
    ) { }

    get userFilePath (): string {
        return resolveUserKnownHostsPath(this.config.store.ssh.knownHostsFile, os.homedir())
    }

    get systemFilePath (): string {
        return systemKnownHostsPath(process.platform, process.env)
    }

    private get legacyEntries (): LegacyKnownHost[] {
        return [...this.config.store.ssh.knownHosts ?? []]
    }

    private async loadSources (): Promise<KnownHostsSource[]> {
        const sources: KnownHostsSource[] = []
        const userFile = this.userFilePath
        for (const file of [userFile, this.systemFilePath]) {
            // The user's file must be readable if it exists (callers fail closed on the error);
            // the system-wide one is optional
            const text = await readKnownHostsFile(file, { tolerateUnreadable: file !== userFile })
            if (text !== null) {
                sources.push({ file, lines: parseKnownHosts(text) })
            }
        }
        return sources
    }

    /** Key types on record for host:port, to ask the server for a key of a known type first */
    async knownKeyTypes (host: string, port: number): Promise<string[]> {
        return knownHostKeyTypes(await this.loadSources(), this.legacyEntries, host, port)
    }

    async check (host: string, port: number, keyBlob: Uint8Array): Promise<HostKeyCheckResult> {
        return checkHostKey(await this.loadSources(), this.legacyEntries, host, port, keyBlob)
    }

    /**
     * Decides whether a connection to host:port may proceed with this host key, asking the user
     * where that is allowed. A changed or revoked key is never accepted from here.
     */
    async verify (host: string, port: number, keyBlob: Uint8Array): Promise<HostKeyVerdict> {
        const strict = !!this.config.store.ssh.verifyHostKeys
        const verdict: HostKeyVerdict = { accepted: false, changedKeyUnverified: false, messages: [] }
        const say = (level: 'info'|'error', text: string, params?: Record<string, unknown>) => {
            verdict.messages.push({ level, text: this.translate.instant(text, params) })
        }

        // eslint-disable-next-line @typescript-eslint/init-declarations
        let check: HostKeyCheckResult
        try {
            check = await this.check(host, port, keyBlob)
        } catch (error) {
            // Fail closed: without the trust store there is nothing to verify against
            say('error', _('Could not read the known hosts file: {error}'), { error: error.message })
            verdict.accepted = !strict
            return verdict
        }
        const endpoint = knownHostsHostToken(host, port)

        if (check.status === 'revoked') {
            say('error', _('The host key of {host} is marked as revoked in {file} (line {line}). Connection blocked.'), {
                host: endpoint, file: check.offending[0].file, line: check.offending[0].lineNumber,
            })
            await this.showBlocked(host, port, keyBlob, check)
            return verdict
        }

        if (!strict) {
            // Verification was switched off by the user: connect, but a changed key is never silent
            if (check.status === 'changed') {
                say('error', _('WARNING: the host key of {host} has CHANGED and host key verification is turned off. Someone could be intercepting this connection.'), { host: endpoint })
                for (const entry of check.offending) {
                    say('error', _('Expected {type} {fingerprint} ({source})'), {
                        type: entry.keyType, fingerprint: entry.fingerprint, source: this.describeSource(entry.file, entry.lineNumber),
                    })
                }
                this.notifications.error(
                    this.translate.instant(_('Host key of {host} has changed'), { host: endpoint }),
                    this.translate.instant(_('Host key verification is turned off, so the connection was not blocked.')),
                )
                verdict.changedKeyUnverified = true
            }
            verdict.accepted = true
            return verdict
        }

        if (check.status === 'match') {
            if (check.matched?.file === null) {
                // Known only from Tabby's old config store: copy it to the file, which is the
                // source of truth, now that the full key is at hand (the old store kept a digest)
                await this.add(host, port, keyBlob).catch(() => null)
            }
            verdict.accepted = true
            return verdict
        }

        if (check.status === 'changed') {
            say('error', _('WARNING: the host key of {host} has CHANGED. Connection blocked.'), { host: endpoint })
            for (const entry of check.offending) {
                say('error', _('Expected {type} {fingerprint} ({source})'), {
                    type: entry.keyType, fingerprint: entry.fingerprint, source: this.describeSource(entry.file, entry.lineNumber),
                })
            }
            say('error', _('To trust the new key, remove the old one in Settings > SSH > Known hosts and connect again.'))
            await this.showBlocked(host, port, keyBlob, check)
            return verdict
        }

        // unknown host, or a key type that is new for a known host: the user decides
        const earlier = this.decisions.take(host, port, keyBlob)
        if (earlier === 'accepted') {
            say('info', _('Host key accepted for this connection attempt'))
            verdict.accepted = true
            return verdict
        }
        if (earlier === 'rejected') {
            say('error', _('The host key was rejected a moment ago. Connect again to be asked again.'))
            return verdict
        }

        const answer = await this.prompt(host, port, keyBlob, check)
        if (answer === 'save' || answer === 'once') {
            // The answer is about what the dialog showed. It may have been open for a long time,
            // and one dialog answers every tab that is connecting to the host: decide on what is
            // on record now.
            try {
                const current = await this.check(host, port, keyBlob)
                if (current.status === 'changed' || current.status === 'revoked') {
                    say('error', _('The known hosts changed while the question was open and no longer allow this key. Connection blocked.'))
                    return verdict
                }
            } catch (error) {
                say('error', _('Could not read the known hosts file: {error}'), { error: error.message })
                return verdict
            }
        }
        if (answer === 'save') {
            try {
                await this.add(host, port, keyBlob)
                say('info', _('Host key saved to {file}'), { file: this.userFilePath })
            } catch (error) {
                if (error instanceof HostKeyConflictError) {
                    // Recorded with another key between the check above and the write
                    say('error', _('The known hosts changed while the question was open and no longer allow this key. Connection blocked.'))
                    return verdict
                }
                this.notifications.error(this.translate.instant(_('Could not save the host key')), error.message)
                this.decisions.remember(host, port, keyBlob, 'accepted')
            }
            verdict.accepted = true
        } else if (answer === 'once') {
            this.decisions.remember(host, port, keyBlob, 'accepted')
            verdict.accepted = true
        } else {
            this.decisions.remember(host, port, keyBlob, 'rejected')
            say('error', _('Host key rejected'))
        }
        return verdict
    }

    /** Appends the key to the user's known_hosts file unless it is already listed there */
    async add (host: string, port: number, keyBlob: Uint8Array): Promise<void> {
        const file = this.userFilePath
        const existing = await readKnownHostsFile(file) ?? ''
        const current = checkHostKey([{ file, lines: parseKnownHosts(existing) }], [], host, port, keyBlob)
        if (current.status === 'match') {
            return
        }
        if (current.status === 'changed' || current.status === 'revoked') {
            throw new HostKeyConflictError()
        }
        const line = formatKnownHostsLine(host, port, keyBlob, { hash: !!this.config.store.ssh.hashKnownHosts })
        await appendToKnownHostsFile(file, textToAppend(existing, line))
    }

    /** Everything that is trusted (or revoked), for the settings page */
    async list (): Promise<KnownHostListItem[]> {
        const items: KnownHostListItem[] = []
        const userFile = this.userFilePath
        for (const source of await this.loadSources()) {
            for (const line of source.lines) {
                if (line.kind !== 'entry') {
                    continue
                }
                items.push({
                    file: source.file,
                    lineNumber: line.lineNumber,
                    raw: line.raw,
                    hosts: line.hashed ? '' : line.hostField,
                    hashed: !!line.hashed,
                    marker: line.marker,
                    keyType: line.keyType,
                    fingerprint: fingerprintSHA256(line.keyBlob),
                    // the file is handled as bytes; comments are usually UTF-8
                    comment: Buffer.from(line.comment, 'latin1').toString('utf8'),
                    removable: source.file === userFile,
                    matchesHost: query => hostTokensForQuery(query).some(token => lineMatchesHostToken(line, token)),
                })
            }
        }
        for (const entry of this.legacyEntries) {
            const token = knownHostsHostToken(entry.host, entry.port)
            items.push({
                file: null,
                lineNumber: 0,
                raw: '',
                hosts: token,
                hashed: false,
                marker: null,
                keyType: entry.type,
                fingerprint: legacyDigestToFingerprint(entry.digest),
                comment: '',
                removable: true,
                matchesHost: query => hostTokensForQuery(query).includes(token),
            })
        }
        return items
    }

    /**
     * Removes one entry. For the file this rewrites it without that line (previous content is kept
     * as `known_hosts.old`); the next connection to the host goes through the unknown-host prompt.
     */
    async forget (item: KnownHostListItem): Promise<void> {
        if (!item.removable) {
            throw new Error('This entry is read-only')
        }
        if (item.file === null) {
            this.config.store.ssh.knownHosts = this.legacyEntries.filter(x =>
                !(knownHostsHostToken(x.host, x.port) === item.hosts && x.type === item.keyType && legacyDigestToFingerprint(x.digest) === item.fingerprint),
            )
            await this.config.save()
            return
        }
        const text = await readKnownHostsFile(item.file)
        if (text === null) {
            return
        }
        const lines = parseKnownHosts(text)
        // The file may have been edited since it was listed: go by content, not by position alone
        let target = lines.find(x => x.lineNumber === item.lineNumber && x.raw === item.raw)
        if (!target) {
            const sameContent = lines.filter(x => x.raw === item.raw)
            if (sameContent.length !== 1) {
                throw new Error(this.translate.instant(_('The known hosts file has changed, please refresh the list')))
            }
            target = sameContent[0]
        }
        await rewriteKnownHostsFile(item.file, text, removeLines(text, [target.lineNumber]))
    }

    describeSource (file: string|null, lineNumber: number): string {
        if (file === null) {
            return this.translate.instant(_('saved by Tabby'))
        }
        return `${file}:${lineNumber}`
    }

    openSettings (): void {
        const existing = this.app.tabs.find(tab => tab instanceof SettingsTabComponent)
        if (existing) {
            (existing as SettingsTabComponent).activeTab = 'ssh'
            this.app.selectTab(existing)
        } else {
            this.app.openNewTabRaw({ type: SettingsTabComponent, inputs: { activeTab: 'ssh' } })
        }
    }

    /** One dialog per host key, however many tabs are connecting to the host at the same time */
    private prompt (host: string, port: number, keyBlob: Uint8Array, check: HostKeyCheckResult): Promise<HostKeyPromptResult> {
        const key = HostKeyDecisionCache.keyFor(host, port, keyBlob)
        let pending = this.pendingPrompts.get(key)
        if (!pending) {
            const modal = this.ngbModal.open(HostKeyPromptModalComponent, { backdrop: 'static' })
            const instance: HostKeyPromptModalComponent = modal.componentInstance
            instance.host = host
            instance.port = port
            instance.check = check
            instance.canSave = !!host.trim()
            instance.userFile = this.userFilePath
            instance.legacyLabel = this.describeSource(null, 0)
            pending = (modal.result as Promise<HostKeyPromptResult>)
                .catch(() => 'cancel' as const)
                .finally(() => this.pendingPrompts.delete(key))
            this.pendingPrompts.set(key, pending)
        }
        return pending
    }

    /**
     * Explains a blocked key. The dialog has no way to proceed; it can only lead to the settings
     * page, where removing the old key is a separate, explicit step.
     */
    private async showBlocked (host: string, port: number, keyBlob: Uint8Array, check: HostKeyCheckResult): Promise<void> {
        // Already explained during this connection attempt (the tab retries a failed connection)
        if (this.decisions.take(host, port, keyBlob) === 'blocked') {
            return
        }
        this.decisions.remember(host, port, keyBlob, 'blocked')
        const answer = await this.prompt(host, port, keyBlob, check)
        // Again, now that the dialog is closed: the retry starts from here, however long it was open
        this.decisions.remember(host, port, keyBlob, 'blocked')
        if (answer === 'settings') {
            this.openSettings()
        }
    }
}
