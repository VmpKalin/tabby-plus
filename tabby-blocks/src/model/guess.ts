/**
 * Whether a line looks like a shell prompt with a command after it: "user@host:~$ ls",
 * "host dir % ls", "PS C:\\> dir", "mysql> select 1". Asked only when Enter is pressed on that line,
 * and only decides whether it gets a bar, so a wrong answer costs a tint and nothing else.
 */
export function looksLikeCommandLine (text: string): boolean {
    return /^.{0,300}?[$#%>\u276f\u279c\u03bb\u00bb\u203a]\s+\S/.test(text.substring(0, 2000))
}
