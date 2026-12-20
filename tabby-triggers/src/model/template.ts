// Text of a desktop notification. Pure module.
//
// Both the matched text and the tab title are chosen by whatever runs in the terminal, so
// what goes into a notification is plain text: no control characters, nothing that reorders
// the text on screen, and a fixed maximum length.

export const MAX_TITLE_LENGTH = 80
export const MAX_BODY_LENGTH = 200
export const MAX_MATCH_LENGTH = 120

export interface TemplateValues {
    match: string
    tab: string
    trigger: string
}

/**
 * Removes C0/C1 control characters, bidirectional overrides and isolates, zero-width and other
 * invisible format characters, turns every run of whitespace into one space, and cuts to length.
 */
export function sanitizeText (text: string, maxLength: number): string {
    const clean = text
        // eslint-disable-next-line no-control-regex
        .replace(/[\u0000-\u0008\u000e-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    if (clean.length <= maxLength) {
        return clean
    }
    let cut = clean.slice(0, Math.max(0, maxLength - 1))
    // Not half of a surrogate pair
    if (/[\ud800-\udbff]$/.test(cut)) {
        cut = cut.slice(0, -1)
    }
    return `${cut}…`
}

/**
 * Replaces `{match}`, `{tab}` and `{trigger}` and nothing else, in one pass: a placeholder
 * that appears inside the matched text stays as it is.
 */
export function renderTemplate (template: string, values: TemplateValues, maxLength: number): string {
    const safe: TemplateValues = {
        match: sanitizeText(values.match, MAX_MATCH_LENGTH),
        tab: sanitizeText(values.tab, MAX_TITLE_LENGTH),
        trigger: sanitizeText(values.trigger, MAX_TITLE_LENGTH),
    }
    const rendered = template.replace(/\{(match|tab|trigger)\}/g, (_, name: keyof TemplateValues) => safe[name])
    return sanitizeText(rendered, maxLength)
}
