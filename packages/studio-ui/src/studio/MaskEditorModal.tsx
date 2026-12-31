import React, { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, Brush, Check, Eraser, Loader2, RotateCcw, RotateCw, Trash2 } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '../ui/dialog'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { Slider } from '../ui/controls'

export interface MaskEditorSavePayload {
  /** Black-and-white mask PNG bytes (white = painted mask) */
  pngBytes: number[]
  /** Black-and-white mask PNG Blob */
  maskBlob: Blob
  /** ComfyUI-compatible RGBA image where painted region has alpha = 0 */
  comfyAlphaBlob: Blob
  feather: number
  grow: number
  denoise: number
}

export interface MaskEditorModalProps {
  open: boolean
  imageUrl: string
  /** 已有黑白蒙版图片 URL（再次打开蒙版编辑器时自动回显上次涂抹区域，支持继续修改或擦除） */
  existingMaskUrl?: string | null
  title?: string
  showParams?: boolean
  initialFeather?: number
  initialGrow?: number
  initialDenoise?: number
  onClose: () => void
  requirePaint?: boolean
  onSave: (payload: MaskEditorSavePayload) => Promise<void> | void
}

const MAX_MASK_HISTORY = 25

export const MaskEditorModal: React.FC<MaskEditorModalProps> = ({
  open,
  imageUrl,
  existingMaskUrl = null,
  title = '局部重绘蒙版',
  showParams = true,
  initialFeather = 12,
  initialGrow = 0,
  initialDenoise = 0.85,
  onClose,
  requirePaint = false,
  onSave
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null)
  const displayCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const baseCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const maskCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const tintCanvasRef = useRef<HTMLCanvasElement | null>(null)
  const historyRef = useRef<ImageData[]>([])
  const redoHistoryRef = useRef<ImageData[]>([])
  const drawingRef = useRef(false)
  const lastPtRef = useRef<{ x: number; y: number } | null>(null)

  const [tool, setTool] = useState<'brush' | 'eraser'>('brush')
  const [brushSize, setBrushSize] = useState(44)
  const [feather, setFeather] = useState(initialFeather)
  const [grow, setGrow] = useState(initialGrow)
  const [denoise, setDenoise] = useState(initialDenoise)
  const [saving, setSaving] = useState(false)
  const [loadingImage, setLoadingImage] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [imgSize, setImgSize] = useState({ w: 0, h: 0 })
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)
  const [retrySeq, setRetrySeq] = useState(0)
  const [hoverBrush, setHoverBrush] = useState<{ x: number; y: number; sizePx: number } | null>(null)

  const compositePreview = useCallback(() => {
    const disp = displayCanvasRef.current
    const base = baseCanvasRef.current
    const mask = maskCanvasRef.current
    if (!disp || !base || !mask) return
    const ctx = disp.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, disp.width, disp.height)
    ctx.drawImage(base, 0, 0)

    let tmp = tintCanvasRef.current
    if (!tmp || tmp.width !== mask.width || tmp.height !== mask.height) {
      tmp = document.createElement('canvas')
      tmp.width = mask.width
      tmp.height = mask.height
      tintCanvasRef.current = tmp
    }
    const tCtx = tmp.getContext('2d')
    if (tCtx) {
      tCtx.globalCompositeOperation = 'source-over'
      tCtx.clearRect(0, 0, tmp.width, tmp.height)
      tCtx.drawImage(mask, 0, 0)
      tCtx.globalCompositeOperation = 'source-in'
      tCtx.fillStyle = 'rgba(244, 63, 94, 0.56)'
      tCtx.fillRect(0, 0, tmp.width, tmp.height)
      ctx.drawImage(tmp, 0, 0)
    }
  }, [])

  const performUndo = useCallback(() => {
    const mask = maskCanvasRef.current
    const ctx = mask?.getContext('2d', { willReadFrequently: true })
    if (!mask || !ctx || historyRef.current.length === 0) return
    const current = ctx.getImageData(0, 0, mask.width, mask.height)
    const snap = historyRef.current.pop()!
    redoHistoryRef.current.push(current)
    if (redoHistoryRef.current.length > MAX_MASK_HISTORY) redoHistoryRef.current.shift()
    ctx.putImageData(snap, 0, 0)
    setUndoCount(historyRef.current.length)
    setRedoCount(redoHistoryRef.current.length)
    compositePreview()
  }, [compositePreview])

  const performRedo = useCallback(() => {
    const mask = maskCanvasRef.current
    const ctx = mask?.getContext('2d', { willReadFrequently: true })
    if (!mask || !ctx || redoHistoryRef.current.length === 0) return
    const current = ctx.getImageData(0, 0, mask.width, mask.height)
    const snap = redoHistoryRef.current.pop()!
    historyRef.current.push(current)
    if (historyRef.current.length > MAX_MASK_HISTORY) historyRef.current.shift()
    ctx.putImageData(snap, 0, 0)
    setUndoCount(historyRef.current.length)
    setRedoCount(redoHistoryRef.current.length)
    compositePreview()
  }, [compositePreview])

  useEffect(() => {
    if (!open) {
      drawingRef.current = false
      lastPtRef.current = null
      setHoverBrush(null)
      return
    }
    if (!imageUrl) {
      setLoadError('未找到可绘制蒙版的参考画面')
      setLoadingImage(false)
      return
    }
    let cancelled = false
    setFeather(initialFeather)
    setGrow(initialGrow)
    setDenoise(initialDenoise)
    setSaveError(null)
    setLoadError(null)
    setLoadingImage(true)
    setImgSize({ w: 0, h: 0 })
    setUndoCount(0)
    setRedoCount(0)
    historyRef.current = []
    redoHistoryRef.current = []
    baseCanvasRef.current = null
    maskCanvasRef.current = null
    tintCanvasRef.current = null
    drawingRef.current = false
    lastPtRef.current = null

    const dispInit = displayCanvasRef.current
    if (dispInit) {
      const dCtx = dispInit.getContext('2d')
      dCtx?.clearRect(0, 0, dispInit.width, dispInit.height)
    }

    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onerror = () => {
      if (cancelled) return
      setLoadingImage(false)
      setLoadError('参考画面加载失败，请检查源文件是否存在后重试')
    }
    img.onload = () => {
      if (cancelled) return
      const w = img.naturalWidth
      const h = img.naturalHeight
      if (!w || !h) {
        setLoadingImage(false)
        setLoadError('参考画面尺寸无效，无法打开蒙版编辑器')
        return
      }
      setImgSize({ w, h })

      const base = document.createElement('canvas')
      base.width = w
      base.height = h
      base.getContext('2d')?.drawImage(img, 0, 0)
      baseCanvasRef.current = base

      const mask = document.createElement('canvas')
      mask.width = w
      mask.height = h
      maskCanvasRef.current = mask

      const tint = document.createElement('canvas')
      tint.width = w
      tint.height = h
      tintCanvasRef.current = tint

      const disp = displayCanvasRef.current
      if (disp) {
        disp.width = w
        disp.height = h
      }
      compositePreview()

      // 若该分镜已有已保存的黑白蒙版 PNG，等待回显完成后再允许绘制，彻底避免异步加载覆盖新涂抹笔触
      if (existingMaskUrl) {
        const mImg = new Image()
        mImg.crossOrigin = 'anonymous'
        mImg.onerror = () => {
          if (cancelled) return
          setLoadingImage(false)
        }
        mImg.onload = () => {
          if (cancelled || maskCanvasRef.current !== mask) return
          try {
            const tmp = document.createElement('canvas')
            tmp.width = w
            tmp.height = h
            const tCtx = tmp.getContext('2d', { willReadFrequently: true })
            const mCtx = mask.getContext('2d', { willReadFrequently: true })
            if (tCtx && mCtx) {
              tCtx.drawImage(mImg, 0, 0, w, h)
              const srcData = tCtx.getImageData(0, 0, w, h)
              const px = srcData.data
              for (let i = 0; i < px.length; i += 4) {
                const lum = Math.round((px[i] + px[i + 1] + px[i + 2]) / 3)
                const effAlpha = Math.round((lum * px[i + 3]) / 255)
                if (effAlpha > 12) {
                  px[i] = 255
                  px[i + 1] = 255
                  px[i + 2] = 255
                  px[i + 3] = effAlpha
                } else {
                  px[i] = 0
                  px[i + 1] = 0
                  px[i + 2] = 0
                  px[i + 3] = 0
                }
              }
              mCtx.putImageData(srcData, 0, 0)
              compositePreview()
            }
          } finally {
            setLoadingImage(false)
          }
        }
        mImg.src = existingMaskUrl
      } else {
        setLoadingImage(false)
      }
    }
    img.src =
      retrySeq > 0
        ? `${imageUrl}${imageUrl.includes('?') ? '&' : '?'}_r=${retrySeq}`
        : imageUrl

    return () => {
      cancelled = true
    }
  }, [open, imageUrl, existingMaskUrl, initialFeather, initialGrow, initialDenoise, retrySeq, compositePreview])

  // 在蒙版弹窗内始终接管 Ctrl/Cmd+Z 撤回与 Ctrl+Y / Ctrl+Shift+Z 重做（栈空时也阻断，防止透传触发底层工程撤回）
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault()
        e.stopPropagation()
        performUndo()
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault()
        e.stopPropagation()
        performRedo()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, performUndo, performRedo])

  const getCanvasPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const disp = displayCanvasRef.current
    if (!disp) return { x: 0, y: 0 }
    const rect = disp.getBoundingClientRect()
    return {
      x: (e.clientX - rect.left) * (disp.width / Math.max(1, rect.width)),
      y: (e.clientY - rect.top) * (disp.height / Math.max(1, rect.height))
    }
  }

  const updateHoverBrush = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const disp = displayCanvasRef.current
    const stage = stageRef.current
    if (!disp || !stage || disp.width <= 0 || loadingImage || loadError) {
      setHoverBrush(null)
      return
    }
    const rect = disp.getBoundingClientRect()
    const stageRect = stage.getBoundingClientRect()
    const scale = rect.width / Math.max(1, disp.width)
    setHoverBrush({
      x: e.clientX - stageRect.left,
      y: e.clientY - stageRect.top,
      sizePx: Math.max(6, Math.round(brushSize * scale))
    })
  }

  const pushHistory = () => {
    const mask = maskCanvasRef.current
    const ctx = mask?.getContext('2d', { willReadFrequently: true })
    if (!mask || !ctx) return
    historyRef.current.push(ctx.getImageData(0, 0, mask.width, mask.height))
    if (historyRef.current.length > MAX_MASK_HISTORY) historyRef.current.shift()
    redoHistoryRef.current = []
    setUndoCount(historyRef.current.length)
    setRedoCount(0)
  }

  const drawSegment = (a: { x: number; y: number }, b: { x: number; y: number }) => {
    const mask = maskCanvasRef.current
    const ctx = mask?.getContext('2d')
    if (!ctx) return
    ctx.save()
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    ctx.lineWidth = brushSize
    ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over'
    ctx.strokeStyle = tool === 'eraser' ? 'rgba(0,0,0,1)' : '#ffffff'
    ctx.beginPath()
    ctx.moveTo(a.x, a.y)
    ctx.lineTo(b.x, b.y)
    ctx.stroke()
    ctx.restore()
    compositePreview()
  }

  const finishStroke = () => {
    drawingRef.current = false
    lastPtRef.current = null
  }

  const handleSave = async () => {
    const mask = maskCanvasRef.current
    const base = baseCanvasRef.current
    if (!mask || !base || loadingImage || loadError) return
    setSaving(true)
    setSaveError(null)
    try {
      // 1. White-on-black mask PNG
      const out = document.createElement('canvas')
      out.width = mask.width
      out.height = mask.height
      const ctx = out.getContext('2d')!
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, out.width, out.height)
      ctx.drawImage(mask, 0, 0)
      if (requirePaint) {
        // Read strips to avoid another full-sized copy of a high-resolution image.
        let painted = false
        for (let y=0; y<out.height && !painted; y+=64) {
          const strip=ctx.getImageData(0,y,out.width,Math.min(64,out.height-y)).data
          for (let i=0;i<strip.length;i+=4) {
            if (strip[i] > 0) { painted=true; break }
          }
        }
        if (!painted) throw new Error('还没有选中修复区域，请用笔刷涂出需要修改的部分。')
      }

      const maskBlob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'))
      if (!maskBlob) throw new Error('生成蒙版 PNG 失败')
      const buf = await maskBlob.arrayBuffer()

      // 2. ComfyUI LoadImage alpha-channel PNG (painted mask area punched to alpha = 0)
      const alphaCanvas = document.createElement('canvas')
      alphaCanvas.width = base.width
      alphaCanvas.height = base.height
      const aCtx = alphaCanvas.getContext('2d')!
      aCtx.drawImage(base, 0, 0)
      aCtx.globalCompositeOperation = 'destination-out'
      aCtx.drawImage(mask, 0, 0)

      const comfyAlphaBlob = await new Promise<Blob | null>((resolve) =>
        alphaCanvas.toBlob(resolve, 'image/png')
      )
      if (!comfyAlphaBlob) throw new Error('生成透明通道蒙版 PNG 失败')

      await onSave({
        pngBytes: Array.from(new Uint8Array(buf)),
        maskBlob,
        comfyAlphaBlob,
        feather,
        grow,
        denoise
      })
      onClose()
    } catch (err) {
      setSaveError(String(err).replace(/^Error:\s*/, '') || '保存蒙版失败，请重试')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        if (!v && !saving) onClose()
      }}
    >
      <DialogContent className="flex h-[88vh] max-w-5xl flex-col gap-3.5 p-5">
        <DialogHeader className="flex-row items-center justify-between pr-9">
          <div className="flex items-center gap-2.5">
            <DialogTitle>{title}</DialogTitle>
            {imgSize.w > 0 && (
              <Badge variant="secondary" className="font-mono">
                {imgSize.w}×{imgSize.h}
              </Badge>
            )}
            <DialogDescription className="sr-only">涂抹需要局部修改的区域</DialogDescription>
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={undoCount === 0 || loadingImage || saving}
              title="撤销上一笔 (Ctrl+Z)"
              onClick={performUndo}
            >
              <RotateCcw />
              撤销{undoCount > 0 ? ` (${undoCount})` : ''}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={redoCount === 0 || loadingImage || saving}
              title="重做 (Ctrl+Y)"
              onClick={performRedo}
            >
              <RotateCw />
              重做
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={loadingImage || Boolean(loadError) || saving}
              onClick={() => {
                const mask = maskCanvasRef.current
                const ctx = mask?.getContext('2d')
                if (!mask || !ctx) return
                pushHistory()
                ctx.clearRect(0, 0, mask.width, mask.height)
                compositePreview()
              }}
            >
              <Trash2 />
              清空
            </Button>
          </div>
        </DialogHeader>

        {saveError && (
          <div className="flex items-center gap-2 rounded-xl border border-rose-500/35 bg-rose-500/10 px-3.5 py-2 text-xs text-rose-700 dark:text-rose-200">
            <AlertCircle className="size-4 shrink-0" />
            <span className="flex-1 break-all">{saveError}</span>
          </div>
        )}

        <div
          ref={stageRef}
          className="checker-bg relative flex min-h-0 flex-1 items-center justify-center overflow-hidden rounded-xl border border-[var(--studio-border)] p-4"
        >
          <canvas
            ref={displayCanvasRef}
            onPointerDown={(e) => {
              if (e.button !== 0 || loadingImage || loadError || saving) return
              e.currentTarget.setPointerCapture(e.pointerId)
              pushHistory()
              drawingRef.current = true
              const pt = getCanvasPoint(e)
              lastPtRef.current = pt
              drawSegment(pt, { x: pt.x + 0.1, y: pt.y + 0.1 })
              updateHoverBrush(e)
            }}
            onPointerMove={(e) => {
              updateHoverBrush(e)
              if (!drawingRef.current || !lastPtRef.current) return
              const pt = getCanvasPoint(e)
              drawSegment(lastPtRef.current, pt)
              lastPtRef.current = pt
            }}
            onPointerUp={finishStroke}
            onPointerCancel={finishStroke}
            onLostPointerCapture={finishStroke}
            onPointerLeave={() => setHoverBrush(null)}
            className="max-h-full max-w-full cursor-crosshair rounded-lg object-contain shadow-xl touch-none"
          />

          {loadingImage && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-[var(--studio-surface)]/75 backdrop-blur-xs">
              <Loader2 className="size-6 animate-spin text-[var(--studio-accent)]" />
              <span className="text-xs font-medium text-foreground">正在加载画布与蒙版…</span>
            </div>
          )}

          {loadError && !loadingImage && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-[var(--studio-surface)]/85 p-6 text-center backdrop-blur-xs">
              <AlertCircle className="size-7 text-rose-500" />
              <div className="text-sm font-medium text-foreground">{loadError}</div>
              <Button variant="secondary" size="sm" onClick={() => setRetrySeq((n) => n + 1)}>
                重新加载
              </Button>
            </div>
          )}

          {hoverBrush && !loadingImage && !loadError && (
            <div
              style={{
                left: hoverBrush.x,
                top: hoverBrush.y,
                width: hoverBrush.sizePx,
                height: hoverBrush.sizePx
              }}
              className={
                tool === 'eraser'
                  ? 'pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-black/15 shadow-[0_0_0_1px_rgba(0,0,0,0.55)]'
                  : 'pointer-events-none absolute z-30 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-rose-400 bg-rose-500/20 shadow-[0_0_0_1px_rgba(0,0,0,0.4)]'
              }
            />
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/50 px-4 py-3 text-[13px]">
          <div className="flex items-center gap-2.5">
            <Button variant={tool === 'brush' ? 'destructive' : 'secondary'} size="sm" onClick={() => setTool('brush')}>
              <Brush />
              涂抹重绘区
            </Button>
            <Button variant={tool === 'eraser' ? 'default' : 'secondary'} size="sm" onClick={() => setTool('eraser')}>
              <Eraser />
              橡皮擦
            </Button>

            <div className="ml-2 flex items-center gap-2">
              <span className="text-muted-foreground">笔刷</span>
              <Slider
                min={8}
                max={240}
                step={2}
                value={[brushSize]}
                onValueChange={([v]) => setBrushSize(v)}
                className="w-26"
              />
              <span className="w-8 font-mono tabular-nums text-muted-foreground">{brushSize}</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            {showParams && (
              <>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">羽化</span>
                  <Slider min={0} max={64} value={[feather]} onValueChange={([v]) => setFeather(v)} className="w-22" />
                  <span className="w-6 font-mono tabular-nums text-muted-foreground">{feather}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">外扩</span>
                  <Slider min={0} max={32} value={[grow]} onValueChange={([v]) => setGrow(v)} className="w-18" />
                  <span className="w-6 font-mono tabular-nums text-muted-foreground">{grow}</span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="text-muted-foreground">幅度</span>
                  <Slider
                    min={0.2}
                    max={1}
                    step={0.05}
                    value={[denoise]}
                    onValueChange={([v]) => setDenoise(v)}
                    className="w-22"
                  />
                  <span className="w-8 font-mono tabular-nums text-muted-foreground">{denoise.toFixed(2)}</span>
                </div>
              </>
            )}

            <Button size="pill" disabled={saving || loadingImage || Boolean(loadError)} onClick={handleSave}>
              <Check />
              {saving ? '保存中…' : '应用蒙版'}
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
