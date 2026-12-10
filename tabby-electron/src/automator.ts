/** Placeholder for the application's executable in `extras/automator-workflows` */
export const WORKFLOW_EXE_PLACEHOLDER = '@TABBY_PLUS_EXE@'

/** Quotes a path for /bin/sh; a single quote inside is closed, escaped and reopened */
export function shQuote (value: string): string {
    return `'${value.replace(/'/g, `'\\''`)}'`
}

function xmlEscape (value: string): string {
    return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

/**
 * Finder services are Automator workflows that run a shell command. The repository copy names
 * the executable by a placeholder; an installed copy must name the application it was installed
 * from, wherever that is.
 */
export function fillWorkflow (document: string, exe: string): string {
    return document.split(WORKFLOW_EXE_PLACEHOLDER).join(xmlEscape(shQuote(exe)))
}
