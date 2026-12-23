/**
 * Loads the zsh snippet without touching the user's start-up files, the way kitty and Ghostty do:
 * ZDOTDIR points zsh to our .zshenv, which puts the user's ZDOTDIR back at once, runs the user's
 * own .zshenv, and leaves everything after that to zsh. The snippet waits for the first prompt,
 * so that it comes after ~/.zshrc and does nothing if that has it already.
 */
export const ORIGINAL_ZDOTDIR = 'TABBY_BLOCKS_ZDOTDIR'

export function zshLoader (snippet: string): string {
    return `# Written by Tabby Plus (Settings > Command blocks > Shell integration). Changes are overwritten.
if [[ -n \${${ORIGINAL_ZDOTDIR}+x} ]]; then
    export ZDOTDIR=$${ORIGINAL_ZDOTDIR}
    unset ${ORIGINAL_ZDOTDIR}
else
    unset ZDOTDIR
fi
if [[ -r \${ZDOTDIR-$HOME}/.zshenv ]]; then
    source \${ZDOTDIR-$HOME}/.zshenv
fi
if [[ -o interactive ]]; then
    __tabby_blocks_first_prompt() {
        local __tabby_blocks_first_status=$?
        builtin emulate -L zsh
        precmd_functions=(\${precmd_functions:#__tabby_blocks_first_prompt})
        unfunction __tabby_blocks_first_prompt
${snippet.trimEnd().split('\n').map(x => x ? '        ' + x : x).join('\n')}
        __tabby_blocks_prompt
        return $__tabby_blocks_first_status
    }
    typeset -ga precmd_functions
    precmd_functions+=(__tabby_blocks_first_prompt)
fi
`
}

/** Variables that make this shell load the snippet, or none if it isn't an ordinary zsh */
export function zshEnvironment (command: string, args: string[], env: Record<string, string|undefined>, directory: string): Record<string, string> {
    const isZsh = /(^|\/)zsh$/.test(command)
    // -f and --no-rcs: the user wants no start-up files at all
    if (!isZsh || args.some(x => /^-[a-z]*f/i.test(x) || /^--no-?_?rcs$/i.test(x) || x === '-c')) {
        return {}
    }
    return {
        ZDOTDIR: directory,
        ...env.ZDOTDIR !== undefined ? { [ORIGINAL_ZDOTDIR]: env.ZDOTDIR } : {},
    }
}
