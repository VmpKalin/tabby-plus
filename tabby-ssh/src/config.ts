import { ConfigProvider } from 'tabby-core'

/** @hidden */
export class SSHConfigProvider extends ConfigProvider {
    defaults = {
        ssh: {
            warnOnClose: false,
            winSCPPath: null,
            agentType: 'auto',
            agentPath: null,
            x11Display: null,
            // Legacy store of upstream Tabby, read-only now: keys are saved to the known_hosts file
            knownHosts: [],
            verifyHostKeys: true,
            // Empty = ~/.ssh/known_hosts
            knownHostsFile: '',
            hashKnownHosts: false,
            // 'linked': hosts from ~/.ssh/config are shown as read-only profiles; 'off': not read at all
            configImport: 'linked',
        },
        hotkeys: {
            'restart-ssh-session': [],
            'launch-winscp': [],
            'open-sftp': [],
        },
    }

    platformDefaults = { }
}
