import { test } from 'node:test'
import assert from 'node:assert/strict'
import { brandText } from '../src/forkBranding'

test('the bare name becomes the product name', () => {
    assert.equal(brandText('Thank you for downloading Tabby!', 'Дякуємо що завантажили Tabby!'), 'Дякуємо що завантажили Tabby Plus!')
    assert.equal(brandText('x', 'Tabby를 열기'), 'Tabby Plus를 열기')
    assert.equal(brandText('x', "Puts all of Tabby's configuration"), "Puts all of Tabby Plus's configuration")
    assert.equal(brandText('x', 'Tabby-Konfiguration'), 'Tabby Plus-Konfiguration')
    assert.equal(brandText('x', 'Tabby? Tabby.'), 'Tabby Plus? Tabby Plus.')
})

test('the product name and Tabby Web are left alone', () => {
    assert.equal(brandText('x', 'Tabby Plus is open'), 'Tabby Plus is open')
    assert.equal(brandText('x', 'Get it from the Tabby Web settings window'), 'Get it from the Tabby Web settings window')
    assert.equal(brandText('x', 'Tabby-Web-Dienst'), 'Tabby-Web-Dienst')
})

test('strings that mean upstream keep the name in every language', () => {
    assert.equal(brandText('Based on Tabby', 'Based on Tabby'), 'Based on Tabby')
    assert.equal(brandText('Help translate Tabby', 'Допоможіть перекласти Tabby'), 'Допоможіть перекласти Tabby')
})

test('words that only contain the name and non-strings are untouched', () => {
    assert.equal(brandText('x', 'TabbyDefault tabby Tabbyish'), 'TabbyDefault tabby Tabbyish')
    assert.equal(brandText('x', 'no name here'), 'no name here')
    assert.equal(brandText('x', undefined as any), undefined)
})
