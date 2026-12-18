import { Config } from '@remotion/cli/config'

// PROMO_CHROME: path of an installed Chrome to render with, for systems where the browser that
// Remotion downloads does not draw (seen on macOS 27: every render timed out).
if (process.env.PROMO_CHROME) {
    Config.setChromeMode('chrome-for-testing')
    Config.setBrowserExecutable(process.env.PROMO_CHROME)
}
Config.setVideoImageFormat('png')
