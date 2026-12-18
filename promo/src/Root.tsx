import React from 'react'
import { AbsoluteFill, Composition, Sequence, Still } from 'remotion'
import { Framed, Scene, SceneProps, Title } from './parts'
import { color } from './theme'

const FPS = 30
/** Neighbouring scenes fade through each other for this long */
const OVERLAP = 12

const typing = (prefix: string, count: number, from: number, step: number) =>
    Array.from({ length: count }, (_, index) => ({ name: `${prefix}-${index + 1}`, at: from + index * step }))

const scenes: (SceneProps & { length: number })[] = [
    {
        length: 130, title: 'Local shells and SSH, side by side', note: 'Tabs in a column on the left, split panes, sessions that reconnect',
        shots: [{ name: 'terminal', at: 0 }],
    },
    {
        length: 215, title: 'Every server from your host files', note: 'SSH config, Ansible inventories, /etc/hosts, plain lists', keys: ['⌘', '⇧', 'L'],
        tint: color.green,
        shots: [{ name: 'servers-0', at: 0 }, { name: 'servers-1', at: 55 }, ...typing('servers-type', 7, 100, 5)],
        zoom: { x: 0.3, y: 0.08, scale: 1.14, at: 80 },
    },
    {
        length: 130, title: 'Jump to any tab, host or folder', note: 'One search over open tabs, saved hosts, recent folders and tmux sessions', keys: ['⌃', '⇧', 'Space'],
        tint: color.cyan,
        shots: [{ name: 'terminal', at: 0 }, { name: 'switcher-0', at: 28 }, ...typing('switcher-type', 2, 58, 7)],
        zoom: { x: 0.5, y: 0.02, scale: 1.2, at: 40 },
    },
    {
        length: 150, title: 'Snippets with variables', note: 'Defaults, drop-downs and secrets that are asked for and never stored', keys: ['⌘', '⇧', 'S'],
        tint: color.purple,
        shots: [{ name: 'snippets', at: 0 }, { name: 'snippets-variables', at: 70 }],
        zoom: { x: 0.5, y: 0.1, scale: 1.25, at: 25 },
    },
    {
        length: 130, title: 'Two-pane SFTP', note: 'A transfer queue with pause and resume, driven from the keyboard', keys: ['⌘', '⇧', 'Y'],
        shots: [{ name: 'sftp', at: 0 }],
        zoom: { x: 0.45, y: 0.95, scale: 1.12, at: 50 },
    },
    {
        length: 130, title: 'A changed host key stops the connection', note: 'Never accepted for you: the old key has to be removed by hand',
        tint: color.red,
        shots: [{ name: 'hostkey', at: 0 }],
        zoom: { x: 0.5, y: 0.3, scale: 1.2, at: 35 },
    },
]

const INTRO = 85
const OUTRO = 110
const starts: number[] = []
let cursor = INTRO - OVERLAP
for (const scene of scenes) {
    starts.push(cursor)
    cursor += scene.length - OVERLAP
}
const TOTAL = cursor + OUTRO

const Promo: React.FC = () => (
    <AbsoluteFill style={{ backgroundColor: color.night }}>
        <Sequence durationInFrames={INTRO}>
            <Title length={INTRO} line="A terminal and SSH session manager" small={['Built on Tabby', 'Open source']} />
        </Sequence>
        {scenes.map((scene, index) => (
            <Sequence key={scene.title} from={starts[index]} durationInFrames={scene.length}>
                <Scene {...scene} />
            </Sequence>
        ))}
        <Sequence from={cursor} durationInFrames={OUTRO}>
            <Title length={OUTRO + 30} line="Your servers, one keystroke away" small={['MIT licence', 'A fork of Tabby by Eugeny']} />
        </Sequence>
    </AbsoluteFill>
)

/** Pictures for the README: the name of the file and the screenshot it shows */
export const stills: { id: string, shot: string, tint?: string }[] = [
    { id: 'terminal', shot: 'terminal' },
    { id: 'servers', shot: 'servers-1', tint: color.green },
    { id: 'switcher', shot: 'switcher-type-2', tint: color.cyan },
    { id: 'snippets', shot: 'snippets-variables', tint: color.purple },
    { id: 'sftp', shot: 'sftp' },
    { id: 'host-key', shot: 'hostkey', tint: color.red },
    { id: 'collapsed', shot: 'collapsed' },
]

export const Root: React.FC = () => (
    <>
        <Composition id="Promo" component={Promo} durationInFrames={TOTAL} fps={FPS} width={1920} height={1080} />
        {stills.map(still => (
            <Still key={still.id} id={still.id} component={Framed} width={1600} height={1030} defaultProps={{ shot: still.shot, tint: still.tint }} />
        ))}
    </>
)
