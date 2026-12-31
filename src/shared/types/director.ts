// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
export type DirectorShotMode = 't2v' | 'i2v' | 'fl2v' | 'r2v' | 'v2v' | 'rv2v'
export type DirectorAssetKind = 'image' | 'video' | 'audio'
export type DirectorAudioMode = 'generate' | 'source' | 'mute'
export type DirectorAudioTrackRole = 'sfx' | 'voice' | 'bgm'
export type DirectorQualityPreset =
  | 'turbo_draft'
  | 'standard'
  | 'spectral_fast'
  | 'master_vsr'
  | 'custom'
export type DirectorRefImageSize = 'match' | '1024' | '1280' | '1536' | 'max'

export type McpAccessMode = 'read_only' | 'full'

export interface McpConfig {
  enabled: boolean
  port: number
  token: string
  accessMode: McpAccessMode
}

export interface McpStatus {
  enabled: boolean
  running: boolean
  host: string
  port: number
  token: string
  url: string
  accessMode: McpAccessMode
  error: string
  toolCount: number
  visibleToolCount: number
  transportMode?: 'local' | 'cloud_embedded'
}

export interface StorageDiagnostics {
  diskTotalBytes: number | null
  diskAvailBytes: number | null
  modelsBytes: number
  spillBytes: number
  cacheBytes: number
  previewBytes: number
  uploadsBytes: number
  reclaimableBytes: number
}

export interface CleanupCachesResult {
  freedBytes: number
  stoppedEngine: boolean
  skippedActiveSpill: boolean
}

export interface ServerDirEntry {
  name: string
  path: string
}

export interface ServerDirListing {
  current: string
  parent: string | null
  dirs: ServerDirEntry[]
  presets: ServerDirEntry[]
}

export interface WebAuthStatus {
  authRequired: boolean
  authenticated: boolean
}

export interface WebRuntimeState {
  liveJobs: Record<string, JobProgressEvent>
  downloads: Record<string, DownloadProgressEvent>
}

export interface AppConfig {
  comfyuiModelsDir: string | null
  vramBudget: string
  ramBudget: string
  quantProfile: string
  videoVaePrecision?: string
  idleUnloadSeconds: number
  downloadMirror: string
  platoKey: string | null
  onboardingCompleted: boolean
  customTelaBin: string | null
  mcp?: McpConfig
}

export interface AppPathsInfo {
  portable: boolean
  rootDir: string
  modelsDir: string
  projectsDir: string
  outputsDir: string
  dataDir: string
  telaBin: string
  telaRuntimeDir: string
  ffmpegBin: string
  ffprobeBin: string
  hasTelaBin: boolean
  hasFfmpeg: boolean
}

export interface HardwareRecommendation {
  tierId: string
  tierLabel: string
  vramBudget: string
  quantProfile: string
  recommendedPackId: string
  summary: string
  warnings: string[]
  supported: boolean
}

export interface ModelInventory {
  diffusionModels: string[]
  textEncoders: string[]
  vaes: string[]
  loras: string[]
  upscalers: string[]
  modelPatches?: string[]
  refmods: string[]
  hasRef2va: boolean
  hasFl2va: boolean
  hasH3Image: boolean
  hasIdeogram: boolean
  hasViggleRemake?: boolean
  hasViggleRemakeSwap?: boolean
  hasViggleRemakeEdit?: boolean
  hasFasth3?: boolean
  hasControlnet?: boolean
  hasPih3?: boolean
  hasPih34step?: boolean
  hasPih32step?: boolean
  hasAnyflow2?: boolean
  hasCodecopsd?: boolean
  hasLatentUpscaler3d?: boolean
  hasTaomateRefvsr?: boolean
  hasVideoVaeFp16?: boolean
  hasTextEncoder: boolean
  hasVideoVae: boolean
  hasAudioVae: boolean
  hasImageVae: boolean
  hasPreviewTae: boolean
  hasRelayvsr: boolean
  hasRelayvsrX4?: boolean
  hasSeedvr2: boolean
  hasSeedvr23b?: boolean
  hasSeedvr27b?: boolean
  defaultRef2va: string | null
  defaultFl2va: string | null
  defaultFasth3?: string | null
  defaultViggleSwap?: string | null
  defaultViggleEdit?: string | null
  defaultControlnet?: string | null
  defaultH3Image?: string | null
  defaultIdeogram?: string | null
  defaultRef2vaTurbo: string | null
  defaultFl2vaTurbo: string | null
  defaultAnyflow2Ref2va?: string | null
  defaultAnyflow2T2va?: string | null
  defaultPih34step?: string | null
  defaultPih32step?: string | null
  defaultCodecopsd?: string | null
  defaultLatentUpscaler3d?: string | null
  defaultTaomateAdapter?: string | null
  defaultTaomateUpsampler?: string | null
  videoReady: boolean
  missingForVideo: string[]
}

export interface DoctorReport {
  telaVersion: string
  ok: boolean
  hasTelaBin: boolean
  hasFfmpeg: boolean
  gpuName: string
  gpuCc: number
  gpuSupported: boolean
  gpuSupportLabel: string
  driverVersion: number
  runtimeVersion: number
  kernelImageOk: boolean
  kernelImageError: string
  vramTotalMb: number
  vramFreeMb: number
  ramTotalMb: number
  ramAvailMb: number
  recommendation: HardwareRecommendation
  inventory: ModelInventory
}

export interface EngineStatus {
  running: boolean
  ready: boolean
  port: number
  vramLoaded: boolean
  vramFreeMb: number
  vramUsedMb?: number
  vramTotalMb: number
  gpuUtilPct?: number | null
  gpuBusy?: boolean
  currentTask?: string | null
  gpuName: string
  activeJobs: number
  queuedJobs: number
  defaultModel: string
  lastError: string | null
  recentLogs: string[]
}

export interface BootstrapInfo {
  paths: AppPathsInfo
  config: AppConfig
  mediaBaseUrl: string
  mediaToken: string
  doctor: DoctorReport
  engine: EngineStatus
}

export interface DirectorMediaRef {
  relPath: string
  originalName?: string | null
  width?: number | null
  height?: number | null
  durationSec?: number | null
}

export interface DirectorAsset {
  id: string
  kind: DirectorAssetKind
  slotIndex: number
  alias: string
  relPath: string
  originalName?: string | null
  thumbRelPath?: string | null
}

export interface DirectorShotLora {
  name: string
  strength: number
  mode: 'fold' | 'branch'
  active: boolean
}

export interface DirectorSourceClip {
  id: string
  relPath: string
  originalName?: string | null
  width: number
  height: number
  fps: number
  durationSec: number
  frameCount: number
  hasAudio: boolean
}

export interface DirectorSourceTimeline {
  clips: DirectorSourceClip[]
}

export interface DirectorRemakePin {
  id: string
  relPath: string
  frame: number
}

export interface DirectorShotTake {
  id: string
  relPath: string
  thumbRelPath?: string | null
  seed?: number | null
  preset?: string | null
  model?: string | null
  durationSec?: number | null
  width?: number | null
  height?: number | null
  wallMs?: number | null
  createdAt: number
  starred?: boolean
  sourceRelPath?: string | null
  sourceTakeId?: string | null
  compareKind?: 'upscale' | 'repaint' | 'remake' | 'mask' | 'controlnet' | string | null
}

export interface DirectorShot {
  id: string
  title: string
  mode: DirectorShotMode
  prompt: string
  durationSec: number
  trimStartSec?: number
  trimEndSec?: number
  seed?: number | null
  startFrame: DirectorMediaRef | null
  endFrame: DirectorMediaRef | null
  refs: DirectorAsset[]
  refVideos: DirectorAsset[]
  refAudios: DirectorAsset[]
  sourceStartSec?: number | null
  sourceEndSec?: number | null
  remakeEnabled: boolean
  remakeMode?: 'swap' | 'edit'
  remakePins: DirectorRemakePin[]
  controlRelPath?: string | null
  controlStrength?: number
  controlStart?: number
  controlEnd?: number
  continuityFromPrev: boolean
  continuityOverlap: number
  continuityRedraw: number
  dubMode: boolean
  maskRelPath: string | null
  maskFeather: number
  maskGrow: number
  maskDenoise: number
  facefix: boolean
  refmodId: string | null
  refmodStrength: number
  audioOverride: boolean
  audioMode: DirectorAudioMode
  refImageSize: DirectorRefImageSize
  loras: DirectorShotLora[]
  selectedForRun: boolean
  takes: DirectorShotTake[]
  activeTakeId: string | null
}

export interface DirectorCanvasConfig {
  aspectRatio: string
  megapixels: number
  customWidth: number
  customHeight: number
  fps: number
  audioMode: DirectorAudioMode
}

export interface DirectorPipelineConfig {
  preset: DirectorQualityPreset
  steps: number
  cfg: number
  negativePrompt?: string
  sampler: string
  seed: number
  autoRandomSeed: boolean
  useTurboLora: boolean
  turboStrength: number
  turboEngine?: 'auto' | 'anyflow2' | 'pih3_4step' | 'pih3_2step' | 'fasth3'
  spectralMode: 'off' | 'on' | 'speed'
  stepCache: 'off' | 'liteca' | 'tea'
  upscaler: 'none' | 'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b'
  latentUpscaler?: 'none' | 'h3_3d'
  codecOpsd?: boolean
  windowFrames: number
  windowOverlap: number
  fl2vaModel?: string | null
  ref2vaModel?: string | null
  fl2vaTurboLora?: string | null
  ref2vaTurboLora?: string | null
}

export interface DirectorSharedAssets {
  commonEnabled: boolean
  commonPrompt: string
  images: DirectorAsset[]
  videos: DirectorAsset[]
  audios: DirectorAsset[]
}

export interface DirectorAudioClip {
  id: string
  relPath: string
  name: string
  startSec: number
  trimStartSec: number
  durationSec: number
  sourceDurationSec: number
  volume: number
  fadeInSec: number
  fadeOutSec: number
  muted: boolean
  peaks: number[]
}

export interface DirectorAudioTrack {
  id: string
  name: string
  role: DirectorAudioTrackRole
  volume: number
  muted: boolean
  solo: boolean
  locked: boolean
  clips: DirectorAudioClip[]
}

export interface DirectorProject {
  id: string
  schemaVersion: number
  title: string
  description: string
  createdAt: number
  updatedAt: number
  canvas: DirectorCanvasConfig
  pipeline: DirectorPipelineConfig
  sourceTimeline: DirectorSourceTimeline
  shared: DirectorSharedAssets
  runSelectEnabled: boolean
  shots: DirectorShot[]
  syncToAudio?: boolean
  videoTrackMuted?: boolean
  videoTrackVolume?: number
  audioTracks?: DirectorAudioTrack[]
}

export interface DirectorProjectSummary {
  id: string
  title: string
  description: string
  aspectRatio: string
  shotCount: number
  renderedShotCount: number
  totalDurationSec: number
  updatedAt: number
  createdAt: number
  coverRelPath: string | null
}

export interface DirectorMentionItem {
  id: string
  kind: DirectorAssetKind
  slotIndex: number
  slotNumber: number
  activeNumber: number | null
  tag: string
  alias: string
  pickerLabel: string
  displayLabel: string
  scope: 'shared' | 'shot'
  thumbUrl: string
  relPath: string
}

export interface JobProgressEvent {
  jobId: string
  projectId: string
  shotId: string
  shotTitle: string
  status: 'queued' | 'in_progress' | 'saving' | 'completed' | 'failed' | 'cancelled'
  progress: number
  phaseLabel: string
  elapsedS: number
  previewUrl: string | null
  previewSeq: number
  error: string | null
}

export interface ModelFileSpec {
  id: string
  label: string
  destRel: string
  bytes: number
  sha256: string | null
  modelscopeUrl?: string | null
  installed: boolean
  installedLocation: string | null
  reusableName?: string | null
  isExternal?: boolean
}

export interface ModelsStorageSummary {
  localBytes: number
  localFileCount: number
  externalLinked: boolean
}

export interface RefModInfo {
  name: string
  thumbRelPath: string | null
  description: string | null
  refCount: number | null
  createdAt: number | null
  isExternal: boolean
}

export interface ModelPackInfo {
  id: string
  title: string
  subtitle: string
  badge: string
  category: string
  minVramGb: number
  totalBytes: number
  installedBytes: number
  installed: boolean
  recommended: boolean
  files: ModelFileSpec[]
}

export interface DownloadProgressEvent {
  packId: string
  fileId: string
  fileLabel: string
  fileIndex: number
  totalFiles: number
  downloadedBytes: number
  totalBytes: number
  speedBps: number
  status: 'downloading' | 'verifying' | 'completed' | 'cancelled' | 'failed'
  message: string
}

export interface DetectedShotSegment {
  index: number
  startSec: number
  endSec: number
  durationSec: number
  startFrame: number
  endFrame: number
}

export interface DetectShotsResponse {
  engine: string
  totalDurationSec: number
  totalFrames: number
  fps: number
  cutTimesSec: number[]
  segments: DetectedShotSegment[]
}

export interface ImportedMediaResponse {
  media: DirectorMediaRef
  url: string
  thumbRelPath: string | null
  thumbUrl: string | null
  audioPeaks?: number[] | null
}

export interface ProbedAudioInfo {
  durationSec: number
  peaks: number[]
}

export interface WorkshopImageRequest {
  projectId: string
  mode: 'generate' | 'edit'
  prompt: string
  width: number
  height: number
  seed?: number | null
  model?: string | null
  sourceRelPath?: string | null
  refRelPaths?: string[]
  maskRelPath?: string | null
  maskFeather?: number | null
  denoise?: number | null
  snapback?: boolean | null
  secondPass?: boolean
  secondPassScale?: number
  secondPassDenoise?: number
  secondPassSteps?: number | null
}

export interface WorkshopImageResponse {
  media: DirectorMediaRef
  url: string
  model: string
  width: number
  height: number
}

export interface LicenseBundle {
  telaLicense: string
  thirdPartyNotices: string
}

export interface HistoryAssetItem {
  id: string
  mediaType: DirectorAssetKind
  relPath: string
  thumbRelPath: string | null
  filename: string
  sourceLabel: string
  subtitle: string | null
  createdAt: number
}

export interface QuickOutputItem {
  id: string
  kind: 'video' | 'image' | 'upscale'
  prompt: string
  relPath: string
  thumbRelPath?: string | null
  sourceRelPath?: string | null
  width?: number | null
  height?: number | null
  durationSec?: number | null
  preset?: string | null
  model?: string | null
  seed?: number | null
  wallMs?: number | null
  createdAt: number
}

export type QuickVideoRefMode = 'none' | 'keyframes' | 'omni'

export interface QuickVideoRequest {
  refmodId?: string
  refmodStrength?: number
  prompt: string
  aspectRatio: string
  durationSec: number
  preset: DirectorQualityPreset
  audioMode: 'generate' | 'mute'
  refMode?: QuickVideoRefMode
  firstFramePath?: string | null
  lastFramePath?: string | null
  refImagePaths?: string[]
  refVideoPaths?: string[]
  refAudioPaths?: string[]
  seed?: number | null
  turboEngine?: 'auto' | 'anyflow2' | 'pih3_4step' | 'pih3_2step' | 'fasth3'
  latentUpscale?: boolean
  codecOpsd?: boolean
}

export interface QuickImageRequest {
  mode: 'generate' | 'edit' | 'refine'
  prompt: string
  aspectRatio: string
  megapixels: number
  sourceImagePath?: string | null
  refImagePaths?: string[]
  snapback?: boolean | null
  seed?: number | null
  model?: string | null
  secondPass?: boolean
  secondPassScale?: number
  secondPassDenoise?: number
  secondPassSteps?: number | null
}

export interface QuickUpscaleOptions {
  scale?: number | null
  detail?: number | null
  interval?: number | null
  colorFix?: 'lab' | 'wavelet' | 'adain' | 'off' | null
  noise?: number | null
  tile?: number | null
  tileOverlap?: number | null
  batch?: number | null
  overlap?: number | null
  seed?: number | null
  prompt?: string | null
  denoise?: number | null
  steps?: number | null
}

export interface GenerationRecord {
  id: string
  source: string
  sourceLabel: string
  mediaKind: 'video' | 'image'
  taskKind: string
  taskLabel: string
  status: 'succeeded' | 'failed' | 'cancelled'
  submittedAt: number
  finishedAt: number
  durationMs: number
  projectId?: string | null
  projectTitle?: string | null
  shotId?: string | null
  shotTitle?: string | null
  takeId?: string | null
  quickItemId?: string | null
  prompt: string
  negativePrompt?: string | null
  model?: string | null
  preset?: string | null
  aspectRatio?: string | null
  width?: number | null
  height?: number | null
  mediaDurationSec?: number | null
  fps?: number | null
  frames?: number | null
  steps?: number | null
  cfg?: number | null
  sampler?: string | null
  seed?: number | null
  audioMode?: string | null
  upscaler?: string | null
  refMode?: string | null
  firstFrameRel?: string | null
  lastFrameRel?: string | null
  refImageRels: string[]
  refVideoRels?: string[]
  refAudioRels?: string[]
  sourceRelPath?: string | null
  outputRelPath?: string | null
  outputAbsPath?: string | null
  thumbRelPath?: string | null
  fileSizeBytes?: number | null
  executionPath?: string | null
  error?: string | null
  extraParams?: Record<string, unknown> | null
}

export interface GenerationHistoryQuery {
  mediaKind?: 'all' | 'video' | 'image'
  source?: string
  status?: 'all' | 'succeeded' | 'failed' | 'cancelled'
  projectId?: string
  search?: string
  limit?: number
  offset?: number
}

export interface GenerationHistoryPage {
  total: number
  videoCount: number
  imageCount: number
  succeededCount: number
  failedCount: number
  items: GenerationRecord[]
}

export interface QuickDraftPrefill {
  nonce: number
  tab: 'video' | 'image' | 'upscale'
  prompt?: string
  aspectRatio?: string
  durationSec?: number
  preset?: DirectorQualityPreset
  audioMode?: 'generate' | 'mute'
  refMode?: QuickVideoRefMode
  firstFramePath?: string | null
  lastFramePath?: string | null
  refImagePaths?: string[]
  refVideoPaths?: string[]
  refAudioPaths?: string[]
  turboEngine?: 'auto' | 'anyflow2' | 'pih3_4step' | 'pih3_2step' | 'fasth3'
  latentUpscale?: boolean
  codecOpsd?: boolean
  seed?: number | null
  imageMode?: 'generate' | 'edit'
  imageModel?: 'auto' | 'h3_image' | 'ideogram'
  megapixels?: number
  sourceImagePath?: string | null
  snapback?: boolean | null
  secondPass?: boolean
  secondPassScale?: number
  secondPassDenoise?: number
  secondPassSteps?: number | null
  upscaleSourcePath?: string | null
  upscaler?: 'relayvsr' | 'relayvsr-x4' | 'seedvr2' | 'seedvr2-7b' | 'taomate_refvsr'
  upscalePrompt?: string | null
  upscaleDenoise?: number | null
}
