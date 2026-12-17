import { Injectable } from '@angular/core'
import { PartialProfile } from 'tabby-core'
import { SSHProfile, SSHProfileImporter } from 'tabby-ssh'

import { HostFilesService } from './services/hostFiles.service'

/** Makes the servers ordinary SSH profiles: in the switcher, the profile list and as jump hosts */
@Injectable({ providedIn: 'root' })
export class HostFilesImporter extends SSHProfileImporter {
    constructor (private files: HostFilesService) { super() }

    async getProfiles (): Promise<PartialProfile<SSHProfile>[]> {
        return await this.files.getProfiles() as PartialProfile<SSHProfile>[]
    }
}
