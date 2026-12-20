/**
 * Best-effort removal of secrets from plain-text log lines.
 *
 * This is a safety net, not a guarantee: it knows a handful of common shapes and nothing
 * else. Works on whole lines, so it does not matter how the output was split into chunks.
 */

export const REDACTED = '[redacted]'
export const REDACTED_KEY = '[redacted private key]'

export interface RedactorOptions {
    /** Also replace the whole line that follows a prompt that ended at its colon */
    lineAfterPrompt: boolean
}

// Cheap test that lets ordinary lines skip everything below
const INTERESTING = /pass|pin|otp|code|token|secret|key|bearer|authorization|akia|asia|:\/\/|-----|curl|gh[pousr]_|github_pat_|xox[abprs]-|sk-/i

const KEY_BEGIN = /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY-----/
const KEY_END = /-----END (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY-----/
// A block starts only where the BEGIN marker ends its line; a line that merely mentions one does not
const KEY_BEGIN_AT_END = /-----BEGIN (?:[A-Z0-9]{1,20} ){0,4}PRIVATE KEY-----\s*$/
// What may stand between BEGIN and END: full lines of base64, one shorter last line, and
// before them the headers of the old encrypted format
const KEY_FULL_LINE = /^\s*[A-Za-z0-9+/]{16,76}={0,2}\s*$/
const KEY_LAST_LINE = /^\s*[A-Za-z0-9+/]{1,15}={0,2}\s*$/
const KEY_HEADER = /^(?:(?:Proc-Type|DEK-Info|Comment): .{0,200})?\s*$/
/** A 16384-bit RSA key is about 200 lines; past this the block is no key */
const MAX_KEY_LINES = 200

const PROMPT_WORDS = '(?:pass(?:word|phrase|code)|passwd|PIN|OTP|(?:verification|authentication|security|one-time|2FA|MFA|TOTP) (?:code|token|password))'
const PROMPT_WITH_VALUE = new RegExp(`(\\b${PROMPT_WORDS}\\b[^:=\\n]{0,60}:[ \\t]*)(\\S.*)$`, 'i')
const PROMPT_WITHOUT_VALUE = new RegExp(`\\b${PROMPT_WORDS}\\b[^:=\\n]{0,60}:\\s*$`, 'i')

const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@]{1,100}:)([^\s@/]{1,200})@/gi
const AUTHORIZATION = /(\b(?:Proxy-)?Authorization\s{0,4}[:=]\s{0,4}["']?(?:Bearer|Basic|Digest|Token|Negotiate|ApiKey)\s{1,4})([^\s"']+)/gi
const BEARER = /(\bBearer\s{1,4})([A-Za-z0-9._~+/=-]{16,})/g
const API_KEY_HEADER = /(\b(?:x-api-key|x-auth-token|api-key)\s{0,4}:\s{0,4})([^\s"']+)/gi
const AWS_KEY_ID = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
const AWS_SECRET = /(\b(?:aws_secret_access_key|aws_session_token|SecretAccessKey|SessionToken)["']?\s{0,4}[=:]\s{0,4}["']?)([A-Za-z0-9/+=]{16,})/gi
const ASSIGNMENT = /((?:password|passwd|passphrase|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_.-]{0,40}\s?=\s?)("[^"]*"|'[^']*'|[^\s&;,"']+)/gi
const OPTION = /(--(?:password|passwd|passphrase|token|secret|api-key)[ =])(?!-)(\S+)/gi
// Only on a line with curl in it: elsewhere `-u 1000:1000` is a user and a group
const CURL_USER = /((?:^|\s)(?:-u|--user)[ =]?["']?[^\s:"']{1,100}:)([^\s"']+)/g
// Tokens that announce themselves: GitHub, Slack, and the `sk-` family
const KNOWN_TOKEN = /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|sk-[A-Za-z0-9_-]{20,})/g

export class Redactor {
    private insideKey = false
    private keyLines = 0
    private keyBodySeen = false
    private keyEndDue = false
    private afterPrompt = false
    private options: RedactorOptions

    constructor (options: Partial<RedactorOptions> = {}) {
        this.options = { lineAfterPrompt: false, ...options }
    }

    /** Returns the line to write, or null when the line is left out entirely */
    process (line: string): string|null {
        if (this.insideKey) {
            const end = KEY_END.exec(line)
            if (end) {
                this.insideKey = false
                const rest = line.substring(end.index + end[0].length)
                return rest.trim() ? this.process(rest) : null
            }
            if (this.isKeyLine(line)) {
                return null
            }
            // Not key material (`head -3 id_rsa`, or no key at all): back to normal with this very line
            this.insideKey = false
        }

        if (this.afterPrompt) {
            this.afterPrompt = false
            if (line.trim()) {
                return REDACTED
            }
        }

        if (!INTERESTING.test(line)) {
            return line
        }

        line = this.redactKeys(line)
        if (line.includes('curl')) {
            line = line.replace(CURL_USER, `$1${REDACTED}`)
        }
        line = line
            .replace(URL_CREDENTIALS, `$1${REDACTED}@`)
            .replace(AUTHORIZATION, `$1${REDACTED}`)
            .replace(BEARER, `$1${REDACTED}`)
            .replace(API_KEY_HEADER, `$1${REDACTED}`)
            .replace(AWS_SECRET, `$1${REDACTED}`)
            .replace(AWS_KEY_ID, REDACTED)
            .replace(ASSIGNMENT, `$1${REDACTED}`)
            .replace(OPTION, `$1${REDACTED}`)
            .replace(KNOWN_TOKEN, REDACTED)
            .replace(PROMPT_WITH_VALUE, `$1${REDACTED}`)

        if (this.options.lineAfterPrompt && PROMPT_WITHOUT_VALUE.test(line)) {
            this.afterPrompt = true
        }
        return line
    }

    /** Whether a line inside a key block can be part of the key */
    private isKeyLine (line: string): boolean {
        if (++this.keyLines > MAX_KEY_LINES || this.keyEndDue) {
            return false
        }
        if (KEY_FULL_LINE.test(line)) {
            this.keyBodySeen = true
            return true
        }
        if (!this.keyBodySeen) {
            return KEY_HEADER.test(line)
        }
        if (KEY_LAST_LINE.test(line)) {
            // The short line closes the body: only END may follow
            this.keyEndDue = true
            return true
        }
        return false
    }

    private redactKeys (line: string): string {
        let result = ''
        for (;;) {
            const begin = KEY_BEGIN.exec(line)
            if (!begin) {
                return result + line
            }
            const rest = line.substring(begin.index + begin[0].length)
            const end = KEY_END.exec(rest)
            if (end) {
                // The whole block on one line
                result += line.substring(0, begin.index) + REDACTED_KEY
                line = rest.substring(end.index + end[0].length)
                continue
            }
            if (KEY_BEGIN_AT_END.test(line)) {
                this.insideKey = true
                this.keyLines = 0
                this.keyBodySeen = false
                this.keyEndDue = false
                return result + line.substring(0, begin.index) + REDACTED_KEY
            }
            // A mention of the marker in running text
            return result + line
        }
    }
}
