export interface AuthenticationFailure {
    partialSuccess?: boolean
    remainingMethods: string[]
}

export interface AuthenticationPlan<T> {
    remainingMethods: T[]
    allowedMethods: string[]
}

export function selectNextAuthMethod<T> (
    remainingMethods: readonly T[],
    allowedMethods: readonly string[],
    getAuthType: (method: T) => string,
): T|undefined {
    if (!allowedMethods.length) {
        return remainingMethods[0]
    }
    return remainingMethods.find(method => allowedMethods.includes(getAuthType(method)))
}

export function updateAuthPlanAfterFailure<T> (
    remainingMethods: readonly T[],
    failure: AuthenticationFailure,
    getAuthType: (method: T) => string,
    createPartialSuccessFallback: (authType: string) => T|null,
): AuthenticationPlan<T> {
    const updatedRemainingMethods = [...remainingMethods]
    const updatedAllowedMethods = [...failure.remainingMethods]

    if (failure.partialSuccess) {
        for (const authType of updatedAllowedMethods) {
            if (!updatedRemainingMethods.some(method => getAuthType(method) === authType)) {
                const fallback = createPartialSuccessFallback(authType)
                if (fallback) {
                    updatedRemainingMethods.push(fallback)
                }
            }
        }
    }

    return {
        remainingMethods: updatedRemainingMethods,
        allowedMethods: updatedAllowedMethods,
    }
}

/**
 * The plan for a session that must not send anything stored (its host key differs from the one
 * on record and was let through only because verification is off): stored passwords are dropped,
 * so the password can only come from a prompt the user answers.
 */
export function withoutStoredSecrets<T extends { type: string, savedPassword?: string }> (methods: readonly T[]): T[] {
    const result: T[] = []
    let plainKeyboardInteractive = false
    for (const method of methods) {
        if (method.type === 'saved-password') {
            continue
        }
        if (method.type === 'keyboard-interactive') {
            // The variants differ only in the stored password: one prompted attempt is left
            if (plainKeyboardInteractive) {
                continue
            }
            plainKeyboardInteractive = true
            const copy = { ...method }
            delete copy.savedPassword
            result.push(copy)
            continue
        }
        result.push(method)
    }
    return result
}

/**
 * What is left of a password the user asked to remember once the server has answered the
 * attempt it was sent in with a failure. Only a partial success (the password was right, the
 * server wants another factor) keeps it; a rejected password must not be stored when a later
 * method gets the user in.
 */
export function passwordToRememberAfterFailure (password: string|undefined, failure: Partial<AuthenticationFailure>): string|undefined {
    return failure.partialSuccess ? password : undefined
}
