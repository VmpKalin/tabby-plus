#!/usr/bin/env node
/* eslint-disable @typescript-eslint/prefer-nullish-coalescing */
import { build as builder } from 'electron-builder'
import * as vars from './vars.mjs'
import { execFileSync } from 'child_process'
import * as path from 'path'

const isTag = (process.env.GITHUB_REF || '').startsWith('refs/tags/')

process.env.ARCH = process.env.ARCH || process.arch

if (process.env.GITHUB_HEAD_REF) {
    delete process.env.CSC_LINK
    delete process.env.CSC_KEY_PASSWORD
    process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'
}

// Tabby Plus: with ADHOC_SIGN=1 and no certificate the app is signed ad hoc before it goes into
// the dmg/zip. Apple silicon refuses to start an app with no signature at all.
const adhocSign = !!process.env.ADHOC_SIGN && !process.env.CSC_LINK

process.env.APPLE_ID ??= process.env.APPSTORE_USERNAME
process.env.APPLE_APP_SPECIFIC_PASSWORD ??= process.env.APPSTORE_PASSWORD

builder({
    dir: true,
    mac: ['dmg', 'zip'],
    x64: process.env.ARCH === 'x86_64',
    arm64: process.env.ARCH === 'arm64',
    config: {
        extraMetadata: {
            version: vars.version,
            teamId: process.env.APPLE_TEAM_ID,
        },
        forceCodeSigning: !!process.env.CSC_LINK,
        afterPack: adhocSign ? async context => {
            const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
            // electron-builder flips the fuses after this hook, which changes the executable and would
            // break the signature. Flip them here first: the second pass then writes the same bytes.
            const fuses = context.packager.config.electronFuses
            if (fuses) {
                await context.packager.addElectronFuses(context, await context.packager.generateFuseConfig(fuses))
            }
            execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' })
            execFileSync('codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' })
        } : undefined,
        mac: {
            identity: adhocSign ? null : !process.env.CI || process.env.CSC_LINK ? undefined : null,
            notarize: !!process.env.APPLE_TEAM_ID,
        },
        npmRebuild: process.env.ARCH !== 'arm64',
        publish: process.env.KEYGEN_TOKEN ? [
            vars.keygenConfig,
            {
                provider: 'github',
                channel: `latest-${process.env.ARCH}`,
            },
        ] : undefined,
    },
    publish: (process.env.KEYGEN_TOKEN && isTag) ? 'always' : 'never',
}).catch(e => {
    console.error(e)
    process.exit(1)
})
