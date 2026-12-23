import * as fs from 'fs'
import * as path from 'path'
import { Injectable } from '@angular/core'
import { ConfigService, PlatformService } from 'tabby-core'
import { LocalShellHook } from 'tabby-local'

import { zshEnvironment, zshLoader } from './model/zshLoader'

/** Turns on command blocks in local zsh terminals by itself */
@Injectable()
export class BlocksShellHook extends LocalShellHook {
    constructor (private config: ConfigService, private platform: PlatformService) {
        super()
    }

    getEnvironment (command: string, args: string[], env: Record<string, string>): Record<string, string> {
        const configPath = this.platform.getConfigPath()
        if (process.platform === 'win32' || !configPath || this.config.store.blocks.autoIntegration === false) {
            return {}
        }
        const directory = path.join(path.dirname(configPath), 'shell-integration', 'zsh')
        const result = zshEnvironment(command, args, env, directory)
        if (Object.keys(result).length) {
            this.writeLoader(directory)
        }
        return result
    }

    private writeLoader (directory: string): void {
        const file = path.join(directory, '.zshenv')
        const content = zshLoader(require('./scripts/tabby-blocks.zsh'))
        if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === content) {
            return
        }
        fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
        // Renamed into place: a shell that starts right now never reads half a file
        const temporary = `${file}.${process.pid}`
        fs.writeFileSync(temporary, content, { mode: 0o600 })
        fs.renameSync(temporary, file)
    }
}
