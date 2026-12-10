import assert from 'node:assert/strict'
import test from 'node:test'
import { canAnswerRoundWithSavedPassword, enterAction, firstEmptyIndex, isPasswordLikePrompt, promptLabel } from '../src/session/keyboardInteractive.ts'

// Prompts as sent by the lab servers (test-env/): OpenSSH + PAM + google-authenticator on :2204
// sends "Password: " then "Verification code: " (both hidden) in separate rounds; the asyncssh
// server on :2205 sends "Password: " (hidden) and "Token (echoed): " (visible) in one round.

test('recognises account password prompts', () => {
    assert.equal(isPasswordLikePrompt({ prompt: 'Password: ', echo: false }), true)
    assert.equal(isPasswordLikePrompt({ prompt: 'Password for deploy@db1: ' }), true)
    assert.equal(isPasswordLikePrompt({ prompt: '(current) UNIX password: ', echo: false }), true)
    assert.equal(isPasswordLikePrompt({ prompt: 'Enter passphrase: ', echo: false }), true)
})

test('never treats one-time codes as a password to save', () => {
    for (const prompt of [
        'Verification code: ', 'One-time password (OATH) for `deploy\': ', 'OTP: ', 'Enter your one time password: ',
        'Passcode or option (1-3): ', 'Duo two-factor login. Passcode: ', 'YubiKey for `deploy\': ', 'Token: ',
        'PIN: ', 'Password + verification code: ', 'SMS passcode: ', 'Authenticator code: ',
    ]) {
        assert.equal(isPasswordLikePrompt({ prompt, echo: false }), false, prompt)
    }
    // Visible input is never a password
    assert.equal(isPasswordLikePrompt({ prompt: 'Password: ', echo: true }), false)
    assert.equal(isPasswordLikePrompt({ prompt: 'Type yes to continue: ', echo: true }), false)
    assert.equal(isPasswordLikePrompt({ prompt: 'Token (echoed): ', echo: true }), false)
})

test('a saved password answers a round alone only when nothing else is asked', () => {
    assert.equal(canAnswerRoundWithSavedPassword([{ prompt: 'Password: ', echo: false }]), true)
    // lab-kbdmulti round 1
    assert.equal(canAnswerRoundWithSavedPassword([{ prompt: 'Password: ', echo: false }, { prompt: 'Token (echoed): ', echo: true }]), false)
    // lab-totp round 2
    assert.equal(canAnswerRoundWithSavedPassword([{ prompt: 'Verification code: ', echo: false }]), false)
    assert.equal(canAnswerRoundWithSavedPassword([]), false)
})

test('field labels drop the trailing colon', () => {
    assert.equal(promptLabel('Password: '), 'Password')
    assert.equal(promptLabel('Token (echoed): '), 'Token (echoed)')
    assert.equal(promptLabel('Type yes to continue:'), 'Type yes to continue')
    assert.equal(promptLabel('Open https://example.com/x and enter the code'), 'Open https://example.com/x and enter the code')
    assert.equal(promptLabel(''), '')
})

test('focus goes to the first empty field', () => {
    assert.equal(firstEmptyIndex(['', '']), 0)
    // Password prefilled from the store: the cursor belongs in the code field
    assert.equal(firstEmptyIndex(['secret', '']), 1)
    assert.equal(firstEmptyIndex(['a', 'b']), 0)
    assert.equal(firstEmptyIndex([]), 0)
})

test('Enter moves on, and submits in the last field', () => {
    assert.equal(enterAction(0, 2), 'next')
    assert.equal(enterAction(1, 2), 'submit')
    assert.equal(enterAction(0, 1), 'submit')
})
