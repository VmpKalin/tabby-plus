// The plugin's options, read defensively: the config file is hand-editable. Pure module.

export interface TriggerSettings {
    enabled: boolean
    skipAlternateScreen: boolean
    maxLineLength: number
    maxMatchesPerLine: number
    maxDecorations: number
    maxBacklogLines: number
    notifyOnlyWhenUnattended: boolean
    notifyIntervalMs: number
    slowMatchMs: number
    slowMatchStrikes: number
    overviewRuler: boolean
}

function integer (value: unknown, fallback: number, min: number, max: number): number {
    const number = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback
    return Math.min(max, Math.max(min, number))
}

/** The limits themselves are limited: no setting can remove a bound altogether */
export function readSettings (config: unknown): TriggerSettings {
    const raw = (typeof config === 'object' && config !== null ? config : {}) as Record<string, unknown>
    return {
        enabled: raw.enabled !== false,
        skipAlternateScreen: raw.skipAlternateScreen !== false,
        maxLineLength: integer(raw.maxLineLength, 2000, 80, 10000),
        maxMatchesPerLine: integer(raw.maxMatchesPerLine, 20, 1, 200),
        maxDecorations: integer(raw.maxDecorations, 1000, 0, 10000),
        maxBacklogLines: integer(raw.maxBacklogLines, 5000, 100, 100000),
        notifyOnlyWhenUnattended: raw.notifyOnlyWhenUnattended !== false,
        notifyIntervalMs: integer(raw.notifyIntervalSeconds, 10, 1, 3600) * 1000,
        slowMatchMs: integer(raw.slowMatchMs, 20, 5, 1000),
        slowMatchStrikes: integer(raw.slowMatchStrikes, 3, 1, 100),
        overviewRuler: raw.overviewRuler === true,
    }
}
