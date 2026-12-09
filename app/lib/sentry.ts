const { init } = String(process.type) === 'main' ? require('@sentry/electron/dist/main') : require('@sentry/electron/dist/renderer')

// Fork: upstream's Sentry project must not receive crash reports from this build.
// Crash reporting is off unless a DSN is supplied explicitly.
const SENTRY_DSN = process.env.TABBY_PLUS_SENTRY_DSN
let release = null
try {
    release = require('electron').app.getVersion()
} catch {
    release = require('@electron/remote').app.getVersion()
}

if (SENTRY_DSN && !process.env.TABBY_DEV) {
    init({
        dsn: SENTRY_DSN,
        release,
        integrations (integrations) {
            return integrations.filter(integration => integration.name !== 'Breadcrumbs')
        },
    })
}
