// Fork branding. Everything that distinguishes this fork from upstream Tabby at runtime
// (app name, user-data directory, AppUserModelID, URL scheme) lives here so that a rename
// is a one-file change. Keep APP_ID in sync with `appId` in electron-builder.yml.
//
// This module must be imported before anything that reads app.getPath('userData'):
// the single-instance lock, the config file and the plugins directory all derive from it,
// and they must never collide with an installed upstream Tabby.
import * as fs from 'fs'
import * as path from 'path'
import { app } from 'electron'

export const PRODUCT_NAME = 'Tabby Plus'
export const APP_ID = 'org.tabbyplus'
export const USER_DATA_DIR_NAME = 'tabby-plus'
export const URL_SCHEME = 'tabby-plus'
export const DESKTOP_FILE = 'tabby-plus.desktop'

app.setName(PRODUCT_NAME)
// TABBY_PLUS_USER_DATA_DIR runs a fully separate instance (own single-instance lock, window state
// and remembered tabs), e.g. a test run next to the copy in daily use. TABBY_CONFIG_DIRECTORY alone
// only moves config.yaml.
const userData = process.env.TABBY_PLUS_USER_DATA_DIR
    ? path.resolve(process.env.TABBY_PLUS_USER_DATA_DIR)
    : path.join(app.getPath('appData'), USER_DATA_DIR_NAME)
// Electron only creates the default userData directory itself; an overridden one must exist
// before Application's constructor creates `plugins` inside it.
fs.mkdirSync(userData, { recursive: true })
app.setPath('userData', userData)
