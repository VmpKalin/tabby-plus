import { Component, HostBinding } from '@angular/core'
import { BaseComponent, ConfigService, HostAppService, Platform } from 'tabby-core'

import { DEFAULT_ALPHABET, assignLabels, sanitizeAlphabet } from '../model/labels'
import { scan } from '../model/matcher'
import { BUILTIN_PATTERNS, PatternDef } from '../model/patterns'
import { RegexCheckError, compileUserRegex } from '../model/regexCheck'
import { linesFromText } from '../model/screen'
import { CustomPattern, MAX_CUSTOM_PATTERNS, buildPatterns, sanitizeCustomPatterns } from '../model/settings'

interface TestResult {
    label: string
    pattern: string
    text: string
}

const SAMPLE = [
    'commit 2aca43da5e1f on https://github.com/example/repo/pull/42 by dev@example.com',
    'src/model/screen.ts:12:5 - error in /var/log/app/current.log',
    'i-0123456789abcdef0  10.0.12.7:5432  sg-0a1b2c3d  arn:aws:iam::123456789012:role/deploy',
    'api-server-66b6c48dd5-4jw2x  123e4567-e89b-12d3-a456-426614174000  C:\\Users\\me\\notes.txt',
].join('\n')

/** @hidden */
@Component({
    templateUrl: './quickSelectSettingsTab.component.pug',
    styleUrls: ['./quickSelectSettingsTab.component.scss'],
})
export class QuickSelectSettingsTabComponent extends BaseComponent {
    builtin: PatternDef[] = BUILTIN_PATTERNS
    custom: CustomPattern[] = []
    errors: (string|null)[] = []
    alphabet = ''
    sample = SAMPLE
    results: TestResult[] = []
    resultsNote = ''
    maxCustom = MAX_CUSTOM_PATTERNS
    defaultAlphabet = DEFAULT_ALPHABET
    hotkeyHint: string

    @HostBinding('class.content-box') true

    constructor (
        public config: ConfigService,
        hostApp: HostAppService,
    ) {
        super()
        this.hotkeyHint = hostApp.platform === Platform.macOS ? '⌘-Shift-G' : 'Ctrl-Shift-G'
        this.load()
    }

    private load (): void {
        this.custom = sanitizeCustomPatterns(this.config.store.quickselect.customPatterns)
        this.alphabet = sanitizeAlphabet(this.config.store.quickselect.alphabet)
        this.validate()
        this.runTest()
    }

    isEnabled (pattern: PatternDef): boolean {
        const value = this.config.store.quickselect.patterns[pattern.id]
        return typeof value === 'boolean' ? value : pattern.enabledByDefault
    }

    setEnabled (pattern: PatternDef, value: boolean): void {
        this.config.store.quickselect.patterns[pattern.id] = value
        this.config.save()
        this.runTest()
    }

    addCustom (): void {
        if (this.custom.length >= MAX_CUSTOM_PATTERNS) {
            return
        }
        this.custom.push({ name: '', regex: '', ignoreCase: false, enabled: true })
        this.validate()
    }

    removeCustom (index: number): void {
        this.custom.splice(index, 1)
        this.saveCustom()
    }

    /** While typing: check and try the expression, save when the field is left */
    edited (): void {
        this.validate()
        this.runTest()
    }

    saveCustom (): void {
        this.validate()
        // Entries without an expression yet are rows being typed: kept on screen, not in the config
        this.config.store.quickselect.customPatterns = this.custom
            .filter(x => x.regex)
            .map(x => ({ name: x.name.trim(), regex: x.regex, ignoreCase: !!x.ignoreCase, enabled: x.enabled !== false }))
        this.config.save()
        this.runTest()
    }

    saveAlphabet (): void {
        this.alphabet = sanitizeAlphabet(this.alphabet)
        this.config.store.quickselect.alphabet = this.alphabet
        this.config.save()
        this.runTest()
    }

    resetAlphabet (): void {
        this.alphabet = DEFAULT_ALPHABET
        this.saveAlphabet()
    }

    runTest (): void {
        const settings = this.config.store.quickselect
        const lines = linesFromText(this.sample.slice(0, 20000))
        const { patterns } = buildPatterns(settings.patterns, this.custom.filter(x => x.regex))
        const names = new Map(patterns.map(x => [x.id, x.name]))
        const result = scan(lines, patterns, lines.length, undefined, () => performance.now())
        const labelled = assignLabels(result.matches, sanitizeAlphabet(settings.alphabet))
        // Top to bottom here, as the text reads
        labelled.sort((a, b) => a.line - b.line || a.start - b.start)
        this.results = labelled.slice(0, 200).map(x => ({ label: x.label, pattern: names.get(x.patternId) ?? x.patternId, text: x.text }))
        this.resultsNote = result.slow.length ? `Stopped for taking too long: ${result.slow.join(', ')}` : ''
    }

    private validate (): void {
        this.errors = this.custom.map(item => {
            if (!item.regex) {
                return null
            }
            try {
                compileUserRegex(item.regex, item.ignoreCase)
                return null
            } catch (error) {
                return error instanceof RegexCheckError ? error.message : 'Not a valid regular expression'
            }
        })
    }
}
