import React from 'react'
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import { color, font, mono, SHOT } from './theme'

const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' } as const
const ease = Easing.bezier(0.16, 1, 0.3, 1)

export const Backdrop: React.FC<{ tint?: string }> = ({ tint = color.blue }) => {
    const frame = useCurrentFrame()
    const drift = Math.sin(frame / 90) * 4
    return (
        <AbsoluteFill style={{ backgroundColor: color.night }}>
            <AbsoluteFill style={{ background: `radial-gradient(60% 55% at ${28 + drift}% 18%, ${tint}38 0%, transparent 70%)` }} />
            <AbsoluteFill style={{ background: `radial-gradient(50% 50% at ${80 - drift}% 88%, ${color.purple}2e 0%, transparent 70%)` }} />
        </AbsoluteFill>
    )
}

/** The application window: a screenshot with rounded corners, a shadow and the macOS window buttons */
export const AppWindow: React.FC<{ shot: string, width: number, style?: React.CSSProperties, children?: React.ReactNode }> = ({ shot, width, style, children }) => {
    const height = width * SHOT.height / SHOT.width
    const unit = width / 1440
    return (
        <div style={{
            position: 'relative', width, height, borderRadius: 14 * unit, overflow: 'hidden',
            boxShadow: `0 ${40 * unit}px ${110 * unit}px rgba(0, 0, 0, .6), 0 0 0 1px rgba(255, 255, 255, .09)`,
            backgroundColor: color.panel, ...style,
        }}>
            <Img src={staticFile(`shots/${shot}.png`)} style={{ width, height, display: 'block' }} />
            {children}
            {['#ff5f57', '#febc2e', '#28c840'].map((fill, index) => (
                <div key={fill} style={{
                    position: 'absolute', top: 14 * unit, left: (16 + index * 20) * unit,
                    width: 12 * unit, height: 12 * unit, borderRadius: '50%', backgroundColor: fill,
                }} />
            ))}
        </div>
    )
}

export const Keys: React.FC<{ keys: string[] }> = ({ keys }) => (
    <div style={{ display: 'flex', gap: 8 }}>
        {keys.map(key => (
            <div key={key} style={{
                fontFamily: mono, fontSize: 24, fontWeight: 500, color: color.text, padding: '7px 14px', borderRadius: 9,
                backgroundColor: 'rgba(255, 255, 255, .08)', border: '1px solid rgba(255, 255, 255, .16)', borderBottomWidth: 3,
            }}>{key}</div>
        ))}
    </div>
)

export interface SceneProps {
    title: string
    note: string
    keys?: string[]
    tint?: string
    /** Screenshots in order, each with the frame it appears at */
    shots: { name: string, at: number }[]
    /** Where the camera moves in: a point of the window (0 to 1), how close, and when it starts */
    zoom?: { x: number, y: number, scale: number, at: number }
}

/** One feature: a caption above the window, the window below, and a slow move towards what matters */
export const Scene: React.FC<SceneProps & { length: number }> = ({ title, note, keys, tint, shots, zoom, length }) => {
    const frame = useCurrentFrame()
    const { fps } = useVideoConfig()
    const appear = interpolate(frame, [0, 0.6 * fps], [0, 1], { ...clamp, easing: ease })
    const leave = interpolate(frame, [length - 0.4 * fps, length], [1, 0], clamp)
    const text = interpolate(frame, [0.15 * fps, 0.8 * fps], [0, 1], { ...clamp, easing: ease })
    const closeness = zoom ? interpolate(frame, [zoom.at, zoom.at + 1.1 * fps], [1, zoom.scale], { ...clamp, easing: Easing.inOut(Easing.cubic) }) : 1
    const width = 1440
    return (
        <AbsoluteFill style={{ opacity: Math.min(appear, leave), fontFamily: font }}>
            <Backdrop tint={tint} />
            <div style={{
                position: 'absolute', top: 44, left: 240, right: 240, height: 104, display: 'flex', alignItems: 'center', gap: 28,
                opacity: text, transform: `translateY(${(1 - text) * 16}px)`,
            }}>
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 46, fontWeight: 700, color: '#fff', letterSpacing: -0.8 }}>{title}</div>
                    <div style={{ fontSize: 25, color: color.dim, marginTop: 6 }}>{note}</div>
                </div>
                {keys && <Keys keys={keys} />}
            </div>
            <div style={{
                position: 'absolute', top: 176, left: (1920 - width) / 2,
                transform: `translateY(${(1 - appear) * 60}px) scale(${(0.96 + appear * 0.04) * closeness})`,
                transformOrigin: zoom ? `${zoom.x * 100}% ${zoom.y * 100}%` : '50% 0%',
            }}>
                <AppWindow shot={shots[0].name} width={width}>
                    {shots.slice(1).map(shot => (
                        <Img key={shot.name} src={staticFile(`shots/${shot.name}.png`)} style={{
                            position: 'absolute', inset: 0, width: '100%', height: '100%',
                            opacity: interpolate(frame, [shot.at, shot.at + 3], [0, 1], clamp),
                        }} />
                    ))}
                </AppWindow>
            </div>
        </AbsoluteFill>
    )
}

export const Mark: React.FC<{ size: number }> = ({ size }) => (
    <div style={{
        width: size, height: size, borderRadius: size * 0.24, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: `linear-gradient(140deg, ${color.blue}, ${color.purple})`, boxShadow: `0 ${size * 0.12}px ${size * 0.5}px ${color.blue}55`,
        fontFamily: mono, fontWeight: 500, fontSize: size * 0.46, color: color.night, letterSpacing: -size * 0.03,
    }}>&gt;_</div>
)

export const Title: React.FC<{ length: number, line: string, small: string[] }> = ({ length, line, small }) => {
    const frame = useCurrentFrame()
    const { fps } = useVideoConfig()
    const part = (delay: number) => interpolate(frame, [delay * fps, (delay + 0.7) * fps], [0, 1], { ...clamp, easing: ease })
    const leave = interpolate(frame, [length - 0.4 * fps, length], [1, 0], clamp)
    const rise = (value: number): React.CSSProperties => ({ opacity: value, transform: `translateY(${(1 - value) * 24}px)` })
    return (
        <AbsoluteFill style={{ opacity: leave, fontFamily: font, alignItems: 'center', justifyContent: 'center' }}>
            <Backdrop />
            <div style={{ ...rise(part(0)), transform: `scale(${0.8 + part(0) * 0.2})` }}><Mark size={150} /></div>
            <div style={{ ...rise(part(0.15)), fontSize: 112, fontWeight: 700, color: '#fff', letterSpacing: -3, marginTop: 40 }}>Tabby Plus</div>
            <div style={{ ...rise(part(0.35)), fontSize: 38, color: color.text, marginTop: 14 }}>{line}</div>
            <div style={{ ...rise(part(0.6)), display: 'flex', gap: 14, marginTop: 44 }}>
                {small.map(item => (
                    <div key={item} style={{
                        fontSize: 24, color: color.dim, padding: '9px 20px', borderRadius: 999,
                        border: '1px solid rgba(255, 255, 255, .14)', backgroundColor: 'rgba(255, 255, 255, .04)',
                    }}>{item}</div>
                ))}
            </div>
        </AbsoluteFill>
    )
}

/** A picture for the README: the window on the backdrop, nothing else */
export const Framed: React.FC<{ shot: string, tint?: string }> = ({ shot, tint }) => (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center' }}>
        <Backdrop tint={tint} />
        <AppWindow shot={shot} width={1440} />
    </AbsoluteFill>
)
