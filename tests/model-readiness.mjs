// Run with Node 22.18+ via node --test tests/model-readiness.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { creationModelState, imageChoice, kitModels } from '../src/features/kit/models.ts'

const empty = { videoReady: false, textEncoders: [], vaes: [] }
const ideogram = {
  ...empty, hasIdeogram: true, textEncoders: ['qwen3vl_8b_int8_convrot.safetensors'],
  vaes: ['flux2-vae.safetensors']
}
const h3 = { ...empty, hasH3Image: true, hasTextEncoder: true, hasImageVae: true }

test('an empty library and the preview alone have no creative weights', () => {
  for (const inv of [empty, { ...empty, hasPreviewTae: true }]) {
    const groups = kitModels(inv)
    assert.equal(creationModelState(inv), 'missing')
    assert.equal(new Set(Object.values(groups).flat()).size, 9)
    assert.equal(imageChoice(groups, 'auto', false), null)
  }
})

test('a complete image stack works without video weights', () => {
  for (const [inv, family] of [[ideogram, 'ideogram'], [h3, 'h3_image']]) {
    assert.equal(creationModelState(inv), 'image')
    assert.equal(imageChoice(kitModels(inv), 'auto', false), family)
  }
  assert.equal(creationModelState({ ...ideogram, vaes: [] }), 'missing')
  assert.equal(creationModelState({ ...ideogram, textEncoders: [] }), 'missing')
  assert.equal(creationModelState({ ...h3, hasImageVae: false }), 'missing')
  assert.equal(creationModelState({ ...h3, hasTextEncoder: false }), 'missing')
})

test('video stays available with either H3 video family', () => {
  for (const prop of ['hasFl2va', 'hasRef2va']) {
    const inv = { ...empty, [prop]: true, hasTextEncoder: true,
      hasVideoVae: true, hasAudioVae: true, videoReady: true }
    assert.equal(creationModelState(inv), 'video')
    assert.deepEqual(kitModels(inv).video, [])
  }
})

test('prefer explicit choices, fall back to a working model for stale drafts', () => {
  const both = kitModels({ ...h3, ...ideogram })
  assert.equal(imageChoice(both, 'auto', false), 'h3_image')
  assert.equal(imageChoice(both, 'auto', true), 'ideogram')
  assert.equal(imageChoice(both, 'ideogram', false), 'ideogram')
  assert.equal(imageChoice(kitModels(ideogram), 'h3_image', false), 'ideogram')
  assert.equal(imageChoice(kitModels(h3), 'ideogram', true), 'h3_image')
})
