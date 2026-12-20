import * as path from 'path'
import * as url from 'url'
const __dirname = url.fileURLToPath(new URL('.', import.meta.url))

import config from '../webpack.plugin.config.mjs'

export default () => config({
    name: 'blocks',
    dirname: __dirname,
    // The shell integration snippets are shown and copied as text
    rules: [{ test: /\.(bash|zsh|fish|ps1)$/, type: 'asset/source' }],
})
