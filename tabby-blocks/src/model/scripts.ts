/** The shells there is an integration snippet for, and how to install each */

export type ShellId = 'bash'|'zsh'|'fish'|'powershell'

export interface ShellInfo {
    id: ShellId
    name: string
    /** The start-up file the snippet goes into */
    file: string
    note: string
}

export const SHELLS: ShellInfo[] = [
    {
        id: 'bash',
        name: 'bash',
        file: '~/.bashrc',
        note: 'Needs bash 4.4 or newer for exit statuses and durations. The bash 3.2 that comes with macOS only gets its prompts marked.',
    },
    {
        id: 'zsh',
        name: 'zsh',
        file: '~/.zshrc',
        note: 'Put it after the line that loads your prompt theme, so the theme does not replace the prompt marks.',
    },
    {
        id: 'fish',
        name: 'fish',
        file: '~/.config/fish/config.fish',
        note: 'fish 4 and newer send most of these marks by themselves; the snippet adds the one that tells where the command line starts.',
    },
    {
        id: 'powershell',
        name: 'PowerShell',
        file: '$PROFILE',
        note: 'For Windows PowerShell 5.1 and PowerShell 7. Open the file with: notepad $PROFILE. Exit statuses need PSReadLine, which is on by default.',
    },
]

/** Start and end of the snippet, so that it can be found and removed again */
export function wrapSnippet (script: string): string {
    return `# >>> Tabby Plus command blocks >>>\n${script.replace(/\r\n/g, '\n').trim()}\n# <<< Tabby Plus command blocks <<<\n`
}
