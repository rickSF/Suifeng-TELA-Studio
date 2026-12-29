import type { ModelInventory } from '@/shared/types/director'

// Paths are relative to the shared models directory. A missing optional workflow
// must not force users to download unrelated model families.
export function kitModels(inv: ModelInventory) {
  const h3Text = inv.hasTextEncoder ? [] : ['text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors']
  const video = [
    ...(!inv.hasRef2va && !inv.hasFl2va ? ['diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49.safetensors'] : []),
    ...h3Text,
    ...(!inv.hasVideoVae ? ['vae/minimax_h3_video_vae_int8_convrot.safetensors'] : []),
    ...(!inv.hasAudioVae ? ['vae/minimax_h3_audio_vae_fp32.safetensors'] : [])
  ]
  const h3 = [
    ...(!inv.hasH3Image ? ['diffusion_models/minimax_h3_image_pruned_bf16.safetensors'] : []),
    ...h3Text,
    ...(!inv.hasImageVae ? ['vae/minimax_h3_image_vae_fp16.safetensors'] : [])
  ]
  const ideogram = [
    ...(!inv.hasIdeogram ? ['diffusion_models/ideogram_4.6_int8_convrot.safetensors'] : []),
    ...(!inv.textEncoders.some(n => /qwen3[-_]?vl[-_]?8b/i.test(n)) ? ['text_encoders/qwen3vl_8b_int8_convrot.safetensors'] : []),
    ...(!inv.vaes.some(n => /flux2[-_]?vae/i.test(n)) ? ['vae/flux2-vae.safetensors'] : [])
  ]
  return { video, h3, ideogram }
}

// The engine's videoReady covers the H3 video stack only. A complete
// standalone image stack can be used without installing any video weights.
export function creationModelState(inv: ModelInventory) {
  if (inv.videoReady) return 'video'
  const files = kitModels(inv)
  return !files.ideogram.length || !files.h3.length ? 'image' : 'missing'
}

export function imageChoice(
  models: ReturnType<typeof kitModels>,
  requested: 'auto' | 'ideogram' | 'h3_image',
  edit: boolean
) {
  const h3Ready = !models.h3.length
  const ideoReady = !models.ideogram.length
  if (requested === 'ideogram' && ideoReady) return 'ideogram'
  if (requested === 'h3_image' && h3Ready) return 'h3_image'
  if (ideoReady && (edit || !h3Ready)) return 'ideogram'
  return h3Ready ? 'h3_image' : null
}
