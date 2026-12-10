// Pure module (unit-tested): decisions about keyboard-interactive prompts.

export interface KIPromptLike {
    prompt: string
    echo?: boolean
}

const ONE_TIME = /one[\s-]?time|\botp\b|\btotp\b|verification|verify|\bcode\b|passcode|\btoken\b|\bpin\b|2fa|two[\s-]?factor|authenticator|duo|yubi|challenge|response|sms|push/i
const PASSWORD = /pass\s?word|passphrase/i

/**
 * True for a hidden prompt that asks for the account password. One-time codes are
 * excluded even when the server calls them a "one-time password": saving or
 * replaying them is useless and they must never be stored.
 */
export function isPasswordLikePrompt (prompt: KIPromptLike): boolean {
    if (prompt.echo) {
        return false
    }
    return PASSWORD.test(prompt.prompt) && !ONE_TIME.test(prompt.prompt)
}

/** A saved password may answer a round on its own only if nothing else is asked in it. */
export function canAnswerRoundWithSavedPassword (prompts: readonly KIPromptLike[]): boolean {
    return prompts.length > 0 && prompts.every(isPasswordLikePrompt)
}

/** Label for a field: the server's prompt without the trailing colon and spaces. */
export function promptLabel (prompt: string): string {
    return prompt.replace(/[\s:]+$/, '').trim()
}

/** Index of the first field without a value, or the first field when all are filled. */
export function firstEmptyIndex (responses: readonly string[]): number {
    const index = responses.findIndex(x => !x)
    return index < 0 ? 0 : index
}

/** What Enter does in field `index` of `count`. */
export function enterAction (index: number, count: number): 'next'|'submit' {
    return index >= count - 1 ? 'submit' : 'next'
}
