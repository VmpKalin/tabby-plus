import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { SHELLS, wrapSnippet } from '../src/model/scripts'

const extension = { bash: 'bash', zsh: 'zsh', fish: 'fish', powershell: 'ps1' }
const script = (id: keyof typeof extension) => readFileSync(new URL(`../src/scripts/tabby-blocks.${extension[id]}`, import.meta.url), 'utf8')

test('there is a snippet for every listed shell and it sends all four marks', () => {
    assert.deepEqual(SHELLS.map(x => x.id), ['bash', 'zsh', 'fish', 'powershell'])
    for (const shell of SHELLS) {
        const text = script(shell.id)
        assert.ok(text.includes('133;'), shell.id)
        for (const mark of ['A', 'B', 'C', 'D;']) {
            assert.match(text, new RegExp(`['"}]${mark}|\\b${mark}\\$|${mark}%d|mark ${mark}| "?${mark}`), `${shell.id} sends ${mark}`)
        }
    }
})

test('snippets evaluate nothing and reach for nothing outside the shell', () => {
    const forbidden = [
        /\beval\b/, /\bsource\b/, /Invoke-Expression/i, /\biex\b/i, /\bcurl\b/, /\bwget\b/, /Invoke-WebRequest/i,
        /`/, /\bexec\b/, /\bsudo\b/, /Start-Process/i, /Add-Type/i, /\/dev\/tcp/, /(?<!2)>>?\s*[~/$]/,
        /\bhostname\b/i, /\bwhoami\b/i, /\bPWD\b/, /\$USER\b/, /HISTFILE/, /Get-History/i, /\bhistory\b/,
    ]
    for (const shell of SHELLS) {
        const code = script(shell.id).split('\n').filter(line => !line.trimStart().startsWith('#')).join('\n')
        for (const pattern of forbidden) {
            assert.doesNotMatch(code, pattern, `${shell.id}: ${pattern}`)
        }
    }
    // The only command substitution is bash asking how its own PROMPT_COMMAND is declared
    assert.deepEqual(script('bash').match(/\$\([^)]*\)/g), ['$(declare -p PROMPT_COMMAND 2>/dev/null)'])
    assert.equal(script('zsh').match(/\$\(/g), null)
    assert.equal(script('fish').match(/\(/g), null)
})

test('the only environment variable looked at is TMUX, and only whether it is set', () => {
    const variables = (id: 'bash'|'zsh') => [...new Set((script(id).match(/\$\{?[A-Z][A-Z0-9_]*/g) ?? []).map(x => x.replace(/[${]/g, '')))].sort()
    assert.deepEqual(variables('bash'), ['PROMPT_COMMAND', 'PS0', 'PS1', 'TMUX'])
    assert.deepEqual(variables('zsh'), ['PS1', 'TMUX'])
    assert.match(script('bash'), /-n \$\{TMUX-\}/)
    assert.equal(script('bash').match(/TMUX/g)?.length, 1)
    assert.equal(script('zsh').match(/TMUX/g)?.length, 1)
    assert.equal(script('fish').match(/\$[A-Z]/g), null)
    assert.deepEqual(script('powershell').match(/\$env:\w+/g), ['$env:TMUX'])
})

test('snippets load only in interactive shells and install by what is there, not by a flag', () => {
    // A flag would keep the hooks from coming back after the start-up file reset them and was loaded again
    assert.match(script('bash'), /^if \[\[ \$- == \*i\* \]\]; then$/m)
    assert.match(script('bash'), /if \[\[ \$\{PROMPT_COMMAND\[\*\]-\} != \*__tabby_blocks_precmd\* \]\]; then/)
    assert.match(script('zsh'), /^if \[\[ -o interactive \]\]; then$/m)
    assert.match(script('zsh'), /\$\{precmd_functions\[\*\]-\} " != \*' __tabby_blocks_precmd '\*/)
    assert.match(script('zsh'), /\$\{preexec_functions\[\*\]-\} " != \*' __tabby_blocks_preexec '\*/)
    assert.match(script('fish'), /^if status is-interactive$/m)
    assert.match(script('fish'), /not functions fish_prompt \| string match -q -- '\*__tabby_blocks_fish_prompt\*'/)
    assert.match(script('powershell'), /"\$function:prompt" -notmatch '__TabbyBlocks'/)
    assert.match(script('powershell'), /"\$function:PSConsoleHostReadLine" -notmatch '__TabbyBlocks'/)
    for (const shell of SHELLS) {
        assert.doesNotMatch(script(shell.id), /__tabby_blocks=1|set -g __tabby_blocks 1/, shell.id)
    }
})

test('existing prompt hooks are kept', () => {
    assert.match(script('bash'), /PROMPT_COMMAND=\(__tabby_blocks_precmd "\$\{PROMPT_COMMAND\[@\]\}" __tabby_blocks_prompt\)/)
    assert.match(script('zsh'), /precmd_functions=\(__tabby_blocks_precmd \$\{precmd_functions\[@\]\} __tabby_blocks_prompt\)/)
    assert.match(script('zsh'), /preexec_functions\+=/)
    assert.match(script('fish'), /functions -c fish_prompt __tabby_blocks_fish_prompt/)
    assert.match(script('powershell'), /Prompt = \$function:prompt/)
})

test('the copied snippet has markers to find it again', () => {
    assert.equal(wrapSnippet('a\r\nb\n\n'), '# >>> Tabby Plus command blocks >>>\na\nb\n# <<< Tabby Plus command blocks <<<\n')
})
