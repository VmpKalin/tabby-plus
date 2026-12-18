// Renders the README pictures into ../docs/media
import { execFileSync } from 'node:child_process'

for (const id of ['terminal', 'servers', 'switcher', 'snippets', 'sftp', 'host-key', 'collapsed']) {
    execFileSync('npx', ['remotion', 'still', id, `../docs/media/${id}.png`], { stdio: 'inherit' })
}
