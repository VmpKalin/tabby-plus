/**
 * Whether a tab's own output stream contains what the user types.
 *
 * Normally the remote side echoes, and a password prompt simply does not. But Tabby's stream
 * processor (serial, telnet and raw socket profiles) can echo locally: it copies typed bytes
 * into the output, where a recording would pick them up, passwords included.
 */

export interface EchoSubject {
    /** Profile type, e.g. 'telnet' */
    type?: unknown
    /** The profile's `options.inputMode` */
    inputMode?: unknown
    /** The session's stream processor is echoing right now */
    forceEcho?: unknown
}

export function echoesTypedInput (subject: EchoSubject): boolean {
    // Telnet turns local echo on and off as the server asks, at any time during the session
    if (subject.type === 'telnet' || subject.forceEcho === true) {
        return true
    }
    const mode = subject.inputMode
    // The readline modes draw the line being edited into the output as well
    return typeof mode === 'string' && (mode === 'local-echo' || mode.startsWith('readline'))
}
