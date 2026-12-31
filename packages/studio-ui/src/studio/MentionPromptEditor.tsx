// Modified by rickSF for Suifeng TELA Studio. See NOTICE and CHANGELOG.md.
import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AtSign, Image as ImageIcon, Music, Video } from 'lucide-react'
import { Button } from '../ui/button'
import { Badge } from '../ui/badge'
import { StudioImage } from '../ui/StudioImage'
import {
  DIRECTOR_CAMERA_CHIPS,
  tokenizePromptWithMentions
} from '../lib/directorShared'
import type { SharedAssetKind, SharedMentionItem } from '../types/shared'
import { cn } from '../lib/utils'
import { openMediaLightbox } from './useMediaLightbox'

export interface MentionPromptEditorHandle {
  insertTag: (tag: string) => void
  insertTextAtCursor: (text: string) => void
  focus: () => void
}

export interface MentionPromptEditorProps {
  value: string
  onChange: (next: string) => void
  mentions: SharedMentionItem[]
  placeholder?: string
  rows?: number
  compact?: boolean
  dropdownPlacement?: 'bottom' | 'top'
  showCameraChips?: boolean
  showMentionButton?: boolean
  /** 当可引用素材为空时弹出菜单的提示语 */
  emptyMentionsText?: string
  /** 启用底部可视化拖拽手柄，支持上下自由调整输入框高度 */
  resizable?: boolean
  /** 外部受控高度（用于父容器自定义顶部拖拽条等场景，不渲染内置底部手柄） */
  height?: number
  defaultHeight?: number
  minHeight?: number
  maxHeight?: number
  canInsertMention?: (
    tag: string,
    pendingTags?: string[],
    replacedTags?: string[]
  ) => { ok: boolean; reason?: string }
  onBlocked?: (reason: string) => void
  onSelectMention?: (item: SharedMentionItem) => void
  externalInsert?: { tag: string; nonce: number } | null
  /** 外部插入请求消费完成后回调，供调用方清理 store 里的挂起引用 */
  onExternalInsertHandled?: () => void
}

const HOVER_CARD_WIDTH = 224
const HOVER_CARD_EST_HEIGHT = 220
const MAX_EDITOR_HISTORY = 150

interface EditorHistoryEntry {
  value: string
  caret: number
}

function countMentionTags(text: string): number {
  const matches = text.match(/<(Picture|Video|Audio)\s+\d+\s*>/gi)
  return matches ? matches.length : 0
}

const ICON_SVG: Record<SharedAssetKind, string> = {
  image:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21"/></svg>',
  video:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5"/><rect x="2" y="6" width="14" height="12" rx="2"/></svg>',
  audio:
    '<svg xmlns="http://www.w3.org/2000/svg" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>'
}

function isMentionChip(node: Node | null | undefined): node is HTMLSpanElement {
  return Boolean(
    node &&
      node.nodeType === Node.ELEMENT_NODE &&
      (node as HTMLElement).hasAttribute('data-mention-tag')
  )
}

function serializeNode(node: Node, isRoot = false): string {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue || '').replace(/\u200B/g, '').replace(/\u00A0/g, ' ')
  }
  if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
    return ''
  }
  if (node.nodeType === Node.ELEMENT_NODE) {
    const el = node as HTMLElement
    const mentionTag = el.getAttribute('data-mention-tag')
    if (mentionTag) return mentionTag
    if (el.tagName === 'BR') {
      return el.getAttribute('data-sentinel') === '1' ? '' : '\n'
    }
  }

  let out = ''
  const children = Array.from(node.childNodes)
  for (let i = 0; i < children.length; i++) {
    const child = children[i]
    if (child.nodeType === Node.ELEMENT_NODE) {
      const cel = child as HTMLElement
      const tag = cel.tagName
      if (tag === 'BR' && isRoot && i === children.length - 1) {
        if (cel.getAttribute('data-sentinel') === '1') continue
        if (out.length === 0) continue
      }
      if (tag === 'DIV' || tag === 'P') {
        if (out.length > 0 && !out.endsWith('\n')) out += '\n'
        if (cel.childNodes.length === 1 && cel.firstChild?.nodeName === 'BR') {
          if (i < children.length - 1 || out.endsWith('\n')) out += '\n'
          continue
        }
        out += serializeNode(cel, false)
        continue
      }
    }
    out += serializeNode(child, false)
  }
  return out
}

function ensureTrailingSentinelBr(el: HTMLElement) {
  const sentinels = Array.from(el.querySelectorAll('br[data-sentinel="1"]'))
  const last = el.lastChild
  if (
    sentinels.length === 1 &&
    sentinels[0] === last &&
    last?.previousSibling?.nodeName === 'BR'
  ) {
    return
  }
  if (sentinels.length === 0 && !(last && last.nodeName === 'BR')) {
    return
  }
  sentinels.forEach((n) => n.remove())
  const nextLast = el.lastChild
  if (nextLast && nextLast.nodeName === 'BR') {
    const sentinel = document.createElement('br')
    sentinel.setAttribute('data-sentinel', '1')
    el.appendChild(sentinel)
  }
}

function getChildIndex(node: Node): number {
  const parent = node.parentNode
  if (!parent) return -1
  return Array.prototype.indexOf.call(parent.childNodes, node)
}

/** 精确判断某个 @ 块是否被当前非折叠选区真正覆盖（排除仅贴靠边缘未包含芯片的情况） */
function isChipCoveredByRange(range: Range, chip: HTMLSpanElement): boolean {
  if (range.collapsed || !chip.isConnected) return false
  if (!range.intersectsNode(chip)) return false
  const parent = chip.parentNode
  if (!parent) return false
  const idx = getChildIndex(chip)
  if (idx < 0) return false
  if (range.endContainer === parent && range.endOffset <= idx) return false
  if (range.startContainer === parent && range.startOffset >= idx + 1) return false
  return true
}

/** 计算当前光标在序列化字符串中的逻辑字符偏移，便于外部 value 同步时无损恢复光标 */
function getLogicalCaretOffset(root: HTMLElement): number | null {
  const sel = window.getSelection()
  if (!sel || sel.rangeCount === 0) return null
  const r = sel.getRangeAt(0)
  if (!root.contains(r.startContainer)) return null
  try {
    const prefix = document.createRange()
    prefix.setStart(root, 0)
    prefix.setEnd(r.startContainer, r.startOffset)
    return serializeNode(prefix.cloneContents(), false).length
  } catch {
    return null
  }
}

/** 根据逻辑字符偏移恢复光标位置（始终落在文本精确字符处或 @ 芯片前后，绝不跳回开头） */
function restoreLogicalCaretOffset(root: HTMLElement, targetOffset: number): Range | null {
  const sel = window.getSelection()
  if (!sel) return null
  const clamped = Math.max(0, targetOffset)
  const r = document.createRange()
  let acc = 0
  const children = Array.from(root.childNodes)

  for (const child of children) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const cel = child as HTMLElement
      if (cel.tagName === 'BR') {
        if (cel.getAttribute('data-sentinel') === '1') continue
        if (clamped <= acc) {
          r.setStartBefore(cel)
          r.collapse(true)
          sel.removeAllRanges()
          sel.addRange(r)
          return r
        }
        acc += 1
        if (clamped === acc) {
          r.setStartAfter(cel)
          r.collapse(true)
          sel.removeAllRanges()
          sel.addRange(r)
          return r
        }
        continue
      }
      if (isMentionChip(cel)) {
        const len = (cel.getAttribute('data-mention-tag') || '').length
        if (clamped <= acc) {
          r.setStartBefore(cel)
          r.collapse(true)
          sel.removeAllRanges()
          sel.addRange(r)
          return r
        }
        acc += len
        if (clamped <= acc) {
          r.setStartAfter(cel)
          r.collapse(true)
          sel.removeAllRanges()
          sel.addRange(r)
          return r
        }
        continue
      }
    }
    if (child.nodeType === Node.TEXT_NODE) {
      const text = child as Text
      const len = text.data.length
      if (clamped <= acc + len) {
        r.setStart(text, Math.max(0, Math.min(len, clamped - acc)))
        r.collapse(true)
        sel.removeAllRanges()
        sel.addRange(r)
        return r
      }
      acc += len
    }
  }

  const last = root.lastChild
  if (last && last.nodeName === 'BR' && (last as HTMLElement).getAttribute('data-sentinel') === '1') {
    r.setStartBefore(last)
  } else {
    r.selectNodeContents(root)
    r.collapse(false)
  }
  sel.removeAllRanges()
  sel.addRange(r)
  return r
}

export const MentionPromptEditor = forwardRef<MentionPromptEditorHandle, MentionPromptEditorProps>(
  (
    {
      value,
      onChange,
      mentions,
      placeholder = '描述画面构图、动作、运镜与对白；输入 @ 引用角色/视频/音色…',
      rows = 5,
      compact = false,
      dropdownPlacement = 'bottom',
      showCameraChips = true,
      showMentionButton = true,
      emptyMentionsText = '暂无可引用素材，请先添加图片、视频或音色',
      resizable = false,
      height: controlledHeight,
      defaultHeight,
      minHeight: minHeightProp,
      maxHeight: maxHeightProp = 460,
      canInsertMention,
      onBlocked,
      onSelectMention,
      externalInsert,
      onExternalInsertHandled
    },
    ref
  ) => {
    const rootRef = useRef<HTMLDivElement | null>(null)
    const editorBoxRef = useRef<HTMLDivElement | null>(null)
    const menuPortalRef = useRef<HTMLDivElement | null>(null)
    const menuListRef = useRef<HTMLDivElement | null>(null)
    const editorRef = useRef<HTMLDivElement | null>(null)
    const resizeCleanupRef = useRef<(() => void) | null>(null)
    const lastEmittedRef = useRef<string>(value || '')
    const savedRangeRef = useRef<Range | null>(null)
    const triggerRef = useRef<{ node: Text; atOffset: number; endOffset: number } | null>(null)
    const isComposingRef = useRef(false)
    const lastCompEndTsRef = useRef(0)
    const pendingExternalValueRef = useRef<string | null>(null)
    const chipPointerDownRef = useRef<{ chip: HTMLSpanElement; x: number; y: number } | null>(null)
    const undoStackRef = useRef<EditorHistoryEntry[]>([
      { value: value || '', caret: (value || '').length }
    ])
    const redoStackRef = useRef<EditorHistoryEntry[]>([])
    const lastHistoryKindRef = useRef<'init' | 'typing' | 'structural'>('init')
    const lastHistoryTsRef = useRef<number>(0)

    const computedMinHeight =
      minHeightProp ?? (compact ? Math.max(76, rows * 22 + 16) : Math.max(116, rows * 26 + 24))
    const initialResizableHeight = defaultHeight ?? computedMinHeight
    const [editorHeight, setEditorHeight] = useState(initialResizableHeight)
    const [resizing, setResizing] = useState(false)

    const activeHoverChipRef = useRef<HTMLSpanElement | null>(null)
    const hoverTimerRef = useRef<number | null>(null)

    const [menuOpen, setMenuOpen] = useState(false)
    const [menuFilter, setMenuFilter] = useState('')
    const [activeIdx, setActiveIdx] = useState(0)
    const [menuPos, setMenuPos] = useState<{
      left: number
      width: number
      top?: number
      bottom?: number
      maxListHeight: number
      placement: 'top' | 'bottom'
    } | null>(null)

    const [hoverPreview, setHoverPreview] = useState<{
      item: SharedMentionItem
      left: number
      top?: number
      bottom?: number
      placement: 'top' | 'bottom'
    } | null>(null)

    const mentionsRef = useRef(mentions)
    mentionsRef.current = mentions

    const filteredMentions = useMemo(() => {
      const q = menuFilter.trim().toLowerCase()
      if (!q) return mentions
      return mentions.filter(
        (m) =>
          m.pickerLabel.toLowerCase().includes(q) ||
          m.displayLabel.toLowerCase().includes(q) ||
          m.alias.toLowerCase().includes(q) ||
          (m.fileName || m.comfyName || m.relPath || '').toLowerCase().includes(q)
      )
    }, [mentions, menuFilter])

    const findMentionForTag = useCallback((tag: string): { kind: SharedAssetKind; item: SharedMentionItem | null } => {
      const m = tag.match(/^<(Picture|Video|Audio)\s+(\d+)\s*>$/i)
      const rawKind = (m?.[1] || 'picture').toLowerCase()
      const kind: SharedAssetKind = rawKind === 'video' ? 'video' : rawKind === 'audio' ? 'audio' : 'image'
      const slotNumber = Number(m?.[2]) || 1
      const item = mentionsRef.current.find((x) => x.kind === kind && x.slotNumber === slotNumber) || null
      return { kind, item }
    }, [])

    const styleChip = useCallback(
      (chip: HTMLSpanElement, tag: string) => {
        const { kind, item } = findMentionForTag(tag)
        const missing = !item

        const renderKey = `${tag}|${missing ? '1' : '0'}|${compact ? '1' : '0'}|${item?.displayLabel || ''}|${item?.thumbUrl || ''}`
        if (chip.dataset.renderKey === renderKey) return
        chip.dataset.renderKey = renderKey

        chip.setAttribute('data-mention-tag', tag)
        chip.setAttribute('data-mention-kind', kind)
        chip.contentEditable = 'false'
        chip.draggable = false
        // Suppress native browser tooltip on image/video chips so our floating preview card never collides
        chip.title = missing ? '未找到对应素材' : kind === 'audio' ? item.displayLabel : ''
        chip.className = [
          'inline-flex items-center gap-1.5 align-middle mx-0.5 my-[1px] rounded-md border font-medium leading-none cursor-pointer transition-[color,background-color,border-color,box-shadow]',
          compact ? 'px-1.5 py-[2px] text-[12.5px]' : 'px-2 py-[3px] text-[13.5px]',
          missing
            ? 'border-dashed border-rose-500/55 bg-rose-500/10 text-rose-600 line-through dark:text-rose-300'
            : kind === 'video'
              ? 'border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300'
              : kind === 'audio'
                ? 'border-amber-500/35 bg-amber-500/12 text-amber-700 dark:text-amber-300'
                : 'border-emerald-500/35 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300',
          // 选中态高亮：无论是单击选中、拖拽框选、Shift+方向键还是 Ctrl+A 均呈现清晰选中反馈
          'data-[chip-selected=true]:border-[var(--studio-accent)] data-[chip-selected=true]:bg-blue-500/22 data-[chip-selected=true]:text-blue-700 dark:data-[chip-selected=true]:bg-blue-500/32 dark:data-[chip-selected=true]:text-blue-100 data-[chip-selected=true]:ring-2 data-[chip-selected=true]:ring-[var(--studio-accent)]/75 data-[chip-selected=true]:ring-offset-1 data-[chip-selected=true]:ring-offset-[var(--studio-surface)] data-[chip-selected=true]:shadow-xs'
        ].join(' ')

        chip.replaceChildren()
        const thumbSize = compact ? 'h-[16px] w-[16px]' : 'h-[20px] w-[20px]'
        const makeFallbackIcon = () => {
          const wrap = document.createElement('span')
          wrap.className = `inline-flex ${thumbSize} shrink-0 items-center justify-center rounded-[4px] bg-black/8 dark:bg-white/10 pointer-events-none`
          wrap.innerHTML = ICON_SVG[kind]
          return wrap
        }
        if (item?.thumbUrl) {
          const img = document.createElement('img')
          img.src = item.thumbUrl
          img.alt = ''
          img.draggable = false
          img.className = `${thumbSize} shrink-0 rounded-[4px] object-cover pointer-events-none`
          img.onerror = () => {
            if (img.isConnected) img.replaceWith(makeFallbackIcon())
          }
          chip.appendChild(img)
        } else {
          chip.appendChild(makeFallbackIcon())
        }

        const label = document.createElement('span')
        label.className = 'max-w-[140px] truncate pointer-events-none'
        label.textContent = item?.displayLabel || tag
        chip.appendChild(label)
      },
      [compact, findMentionForTag]
    )

    const buildFragmentFromText = useCallback(
      (text: string): DocumentFragment => {
        const frag = document.createDocumentFragment()
        const segments = tokenizePromptWithMentions(text || '', mentionsRef.current)
        for (const seg of segments) {
          if (seg.type === 'mention') {
            const chip = document.createElement('span')
            styleChip(chip, seg.text)
            frag.appendChild(chip)
          } else if (seg.text) {
            const parts = seg.text.split('\n')
            parts.forEach((part, idx) => {
              if (idx > 0) frag.appendChild(document.createElement('br'))
              if (part) frag.appendChild(document.createTextNode(part))
            })
          }
        }
        return frag
      },
      [styleChip]
    )

    const rebuildDomFromValue = useCallback(
      (text: string) => {
        const el = editorRef.current
        if (!el) return
        el.replaceChildren()
        if (text) {
          el.appendChild(buildFragmentFromText(text))
          ensureTrailingSentinelBr(el)
        }
      },
      [buildFragmentFromText]
    )

    const syncSelectedChips = useCallback(() => {
      const el = editorRef.current
      if (!el) return
      const chips = el.querySelectorAll<HTMLSpanElement>('span[data-mention-tag]')
      if (chips.length === 0) return

      const sel = window.getSelection()
      const hasActiveRange = Boolean(
        sel &&
          sel.rangeCount > 0 &&
          !sel.isCollapsed &&
          el.contains(sel.getRangeAt(0).commonAncestorContainer)
      )
      const range = hasActiveRange && sel ? sel.getRangeAt(0) : null
      chips.forEach((chip) => {
        const selected = Boolean(range && isChipCoveredByRange(range, chip))
        if (selected) {
          if (chip.getAttribute('data-chip-selected') !== 'true') {
            chip.setAttribute('data-chip-selected', 'true')
          }
        } else if (chip.hasAttribute('data-chip-selected')) {
          chip.removeAttribute('data-chip-selected')
        }
      })
    }, [])

    const clearSelectedChipStyles = useCallback(() => {
      const el = editorRef.current
      if (!el) return
      el.querySelectorAll<HTMLSpanElement>('span[data-mention-tag][data-chip-selected]').forEach((chip) => {
        chip.removeAttribute('data-chip-selected')
      })
    }, [])

    const getSingleSelectedChip = useCallback((): HTMLSpanElement | null => {
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || sel.isCollapsed || sel.rangeCount === 0) return null
      const r = sel.getRangeAt(0)
      if (!el.contains(r.commonAncestorContainer)) return null
      if (
        r.startContainer === r.endContainer &&
        r.startContainer.nodeType === Node.ELEMENT_NODE &&
        r.endOffset - r.startOffset === 1
      ) {
        const candidate = r.startContainer.childNodes[r.startOffset]
        if (isMentionChip(candidate)) return candidate
      }
      return null
    }, [])

    const selectChipNode = useCallback(
      (chip: HTMLSpanElement) => {
        const el = editorRef.current
        const sel = window.getSelection()
        if (!el || !sel || !chip.isConnected || !el.contains(chip)) return
        el.focus()
        const r = document.createRange()
        r.selectNode(chip)
        sel.removeAllRanges()
        sel.addRange(r)
        savedRangeRef.current = r.cloneRange()
        syncSelectedChips()
      },
      [syncSelectedChips]
    )

    useEffect(() => {
      const onSelectionChange = () => {
        syncSelectedChips()
      }
      document.addEventListener('selectionchange', onSelectionChange)
      return () => document.removeEventListener('selectionchange', onSelectionChange)
    }, [syncSelectedChips])

    useEffect(() => {
      const normalized = value || ''
      if (isComposingRef.current) {
        pendingExternalValueRef.current = normalized
        return
      }
      const el = editorRef.current
      const domSerialized = el ? serializeNode(el, true) : ''
      if (normalized === lastEmittedRef.current || (el && normalized === domSerialized)) {
        lastEmittedRef.current = normalized
        return
      }
      lastEmittedRef.current = normalized
      undoStackRef.current = [{ value: normalized, caret: normalized.length }]
      redoStackRef.current = []
      lastHistoryKindRef.current = 'init'
      triggerRef.current = null
      setMenuOpen(false)
      setMenuFilter('')
      setHoverPreview(null)
      const hadFocus = Boolean(el && document.activeElement === el)
      const prevCaret = hadFocus && el ? getLogicalCaretOffset(el) : null
      rebuildDomFromValue(normalized)
      if (hadFocus && el && prevCaret !== null) {
        const restored = restoreLogicalCaretOffset(el, Math.min(prevCaret, normalized.length))
        if (restored) savedRangeRef.current = restored.cloneRange()
      }
      syncSelectedChips()
    }, [value, rebuildDomFromValue, syncSelectedChips])

    useEffect(() => {
      rebuildDomFromValue(value || '')
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
      const el = editorRef.current
      if (!el) return
      el.querySelectorAll<HTMLSpanElement>('span[data-mention-tag]').forEach((chip) => {
        const tag = chip.getAttribute('data-mention-tag')
        if (tag) styleChip(chip, tag)
      })
    }, [mentions, styleChip])

    const clearHoverPreview = useCallback(() => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current)
        hoverTimerRef.current = null
      }
      activeHoverChipRef.current = null
      setHoverPreview(null)
    }, [])

    const updateMenuPosition = useCallback(() => {
      const box = editorBoxRef.current || rootRef.current
      if (!box) return
      const rect = box.getBoundingClientRect()
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      if (rect.bottom < 0 || rect.top > vh) {
        setMenuOpen(false)
        triggerRef.current = null
        return
      }
      const width = Math.min(vw - 24, Math.max(280, Math.round(rect.width)))
      const left = Math.max(12, Math.min(vw - width - 12, Math.round(rect.left)))
      const availBelow = Math.max(0, vh - rect.bottom - 12)
      const availAbove = Math.max(0, rect.top - 12)
      const wantTop =
        dropdownPlacement === 'top'
          ? availAbove >= 160 || availAbove >= availBelow
          : availBelow < 240 && availAbove > availBelow
      const placement: 'top' | 'bottom' = wantTop ? 'top' : 'bottom'
      const avail = placement === 'top' ? availAbove : availBelow
      const maxListHeight = Math.max(112, Math.min(240, Math.floor(avail - 46)))
      setMenuPos(
        placement === 'top'
          ? { left, width, bottom: Math.max(12, Math.round(vh - rect.top + 6)), maxListHeight, placement }
          : { left, width, top: Math.max(12, Math.round(rect.bottom + 6)), maxListHeight, placement }
      )
    }, [dropdownPlacement])

    useEffect(() => {
      if (!menuOpen) {
        setMenuPos(null)
        return
      }
      clearHoverPreview()
      updateMenuPosition()
      const onReposition = (e: Event) => {
        if (menuPortalRef.current && e.target instanceof Node && menuPortalRef.current.contains(e.target)) {
          return
        }
        updateMenuPosition()
      }
      const onEscapeKey = (e: KeyboardEvent) => {
        if (e.key === 'Escape') {
          e.preventDefault()
          setMenuOpen(false)
          triggerRef.current = null
        }
      }
      window.addEventListener('resize', updateMenuPosition)
      window.addEventListener('scroll', onReposition, true)
      window.addEventListener('keydown', onEscapeKey)
      return () => {
        window.removeEventListener('resize', updateMenuPosition)
        window.removeEventListener('scroll', onReposition, true)
        window.removeEventListener('keydown', onEscapeKey)
      }
    }, [menuOpen, clearHoverPreview, updateMenuPosition])

    useEffect(() => {
      const onOutside = (e: PointerEvent) => {
        const target = e.target instanceof Node ? e.target : null
        if (!target) return
        if (rootRef.current?.contains(target) || menuPortalRef.current?.contains(target)) {
          return
        }
        setMenuOpen(false)
        triggerRef.current = null
      }
      window.addEventListener('pointerdown', onOutside)
      window.addEventListener('scroll', clearHoverPreview, true)
      window.addEventListener('blur', clearHoverPreview)
      return () => {
        clearHoverPreview()
        resizeCleanupRef.current?.()
        resizeCleanupRef.current = null
        window.removeEventListener('pointerdown', onOutside)
        window.removeEventListener('scroll', clearHoverPreview, true)
        window.removeEventListener('blur', clearHoverPreview)
      }
    }, [clearHoverPreview])

    // 键盘上下键导航 @ 弹出菜单时自动将高亮项滚动至可视区，并在过滤项缩减时钳制索引
    useEffect(() => {
      if (!menuOpen) return
      if (filteredMentions.length > 0 && activeIdx >= filteredMentions.length) {
        setActiveIdx(filteredMentions.length - 1)
        return
      }
      const listEl = menuListRef.current
      if (!listEl) return
      const activeBtn = listEl.querySelector<HTMLElement>(`[data-mention-idx="${activeIdx}"]`)
      activeBtn?.scrollIntoView({ block: 'nearest' })
    }, [menuOpen, activeIdx, filteredMentions.length])

    const recordHistory = useCallback((nextVal: string, nextCaret: number, structural: boolean) => {
      const stack = undoStackRef.current
      const top = stack[stack.length - 1]
      const now = Date.now()

      if (top && top.value === nextVal) {
        top.caret = nextCaret
        return
      }

      redoStackRef.current = []

      const tagCountChanged = !top || countMentionTags(top.value) !== countMentionTags(nextVal)
      const isStructural = structural || tagCountChanged
      const canCoalesce =
        !isStructural &&
        lastHistoryKindRef.current === 'typing' &&
        stack.length >= 2 &&
        now - lastHistoryTsRef.current < 650 &&
        top != null &&
        Math.abs(nextVal.length - top.value.length) <= 4 &&
        !nextVal.endsWith('\n') &&
        !top.value.endsWith('\n')

      if (canCoalesce && top) {
        top.value = nextVal
        top.caret = nextCaret
      } else {
        stack.push({ value: nextVal, caret: nextCaret })
        if (stack.length > MAX_EDITOR_HISTORY) stack.shift()
      }

      lastHistoryKindRef.current = isStructural ? 'structural' : 'typing'
      lastHistoryTsRef.current = now
    }, [])

    const applyHistoryEntry = useCallback(
      (entry: EditorHistoryEntry) => {
        const el = editorRef.current
        if (!el) return
        clearHoverPreview()
        setMenuOpen(false)
        triggerRef.current = null
        lastEmittedRef.current = entry.value
        rebuildDomFromValue(entry.value)
        el.focus()
        const restored = restoreLogicalCaretOffset(
          el,
          Math.max(0, Math.min(entry.caret, entry.value.length))
        )
        if (restored) savedRangeRef.current = restored.cloneRange()
        syncSelectedChips()
        lastHistoryKindRef.current = 'structural'
        onChange(entry.value)
      },
      [clearHoverPreview, rebuildDomFromValue, syncSelectedChips, onChange]
    )

    const performUndo = useCallback(() => {
      const stack = undoStackRef.current
      if (stack.length <= 1) return
      const current = stack.pop()!
      redoStackRef.current.push(current)
      const prev = stack[stack.length - 1]
      applyHistoryEntry(prev)
    }, [applyHistoryEntry])

    const performRedo = useCallback(() => {
      const redo = redoStackRef.current
      if (redo.length === 0) return
      const next = redo.pop()!
      undoStackRef.current.push(next)
      applyHistoryEntry(next)
    }, [applyHistoryEntry])

    const emitChange = useCallback(
      (structural = false) => {
        const el = editorRef.current
        if (!el) return
        const hasText = Boolean((el.textContent || '').replace(/\u200B/g, '').length)
        const hasChip = Boolean(el.querySelector('span[data-mention-tag]'))
        const realBrs = Array.from(el.querySelectorAll('br')).filter((br) => br.getAttribute('data-sentinel') !== '1')
        const hasContent = hasText || hasChip || realBrs.length >= 2

        let next = serializeNode(el, true)
        if (next === '\n' && !hasContent) next = ''
        const caret = getLogicalCaretOffset(el) ?? next.length
        recordHistory(next, caret, structural)
        if (next !== lastEmittedRef.current) {
          lastEmittedRef.current = next
          onChange(next)
        }
      },
      [onChange, recordHistory]
    )

    const saveSelection = () => {
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || sel.rangeCount === 0) return
      const r = sel.getRangeAt(0)
      if (el.contains(r.commonAncestorContainer)) {
        savedRangeRef.current = r.cloneRange()
      }
    }

    const placeCaretAfterNode = (node: Node) => {
      const sel = window.getSelection()
      if (!sel || !node.parentNode) return
      const r = document.createRange()
      r.setStartAfter(node)
      r.collapse(true)
      sel.removeAllRanges()
      sel.addRange(r)
      savedRangeRef.current = r.cloneRange()
    }

    const placeCaretBeforeNode = (node: Node) => {
      const sel = window.getSelection()
      if (!sel || !node.parentNode) return
      const r = document.createRange()
      r.setStartBefore(node)
      r.collapse(true)
      sel.removeAllRanges()
      sel.addRange(r)
      savedRangeRef.current = r.cloneRange()
    }

    const getInsertRange = (): Range | null => {
      const el = editorRef.current
      if (!el) return null
      if (triggerRef.current && el.contains(triggerRef.current.node)) {
        const { node, atOffset, endOffset } = triggerRef.current
        const r = document.createRange()
        const maxLen = node.data.length
        r.setStart(node, Math.min(atOffset, maxLen))
        r.setEnd(node, Math.min(endOffset, maxLen))
        triggerRef.current = null
        return r
      }
      if (savedRangeRef.current && el.contains(savedRangeRef.current.commonAncestorContainer)) {
        return savedRangeRef.current.cloneRange()
      }
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        return sel.getRangeAt(0).cloneRange()
      }
      const r = document.createRange()
      const last = el.lastChild
      if (last && last.nodeName === 'BR' && (last as HTMLElement).getAttribute('data-sentinel') === '1') {
        r.setStartBefore(last)
      } else {
        r.selectNodeContents(el)
        r.collapse(false)
      }
      return r
    }

    const extractTagsInRange = useCallback((range: Range | null): string[] => {
      if (!range || range.collapsed) return []
      try {
        const text = serializeNode(range.cloneContents(), false)
        const matches = text.match(/<(Picture|Video|Audio)\s+\d+\s*>/gi)
        return matches ? Array.from(matches) : []
      } catch {
        return []
      }
    }, [])

    const getActiveReplacedTags = useCallback((): string[] => {
      const el = editorRef.current
      if (!el) return []
      const sel = window.getSelection()
      if (sel && sel.rangeCount > 0 && !sel.isCollapsed && el.contains(sel.getRangeAt(0).commonAncestorContainer)) {
        return extractTagsInRange(sel.getRangeAt(0))
      }
      if (
        savedRangeRef.current &&
        !savedRangeRef.current.collapsed &&
        el.contains(savedRangeRef.current.commonAncestorContainer)
      ) {
        return extractTagsInRange(savedRangeRef.current)
      }
      return []
    }, [extractTagsInRange])

    const checkTextTagsAllowed = useCallback(
      (text: string, replacedTags?: string[]): { ok: boolean; reason?: string } => {
        if (!canInsertMention || !text) return { ok: true }
        const matches = text.match(/<(Picture|Video|Audio)\s+\d+\s*>/gi)
        if (!matches?.length) return { ok: true }
        const accepted: string[] = []
        for (const tag of matches) {
          const res = canInsertMention(tag, accepted, replacedTags)
          if (!res.ok) return res
          accepted.push(tag)
        }
        return { ok: true }
      },
      [canInsertMention]
    )

    const insertTagAtCaret = useCallback(
      (tag: string) => {
        const el = editorRef.current
        if (!el) return
        const hadTrigger = Boolean(triggerRef.current && el.contains(triggerRef.current.node))
        const replacedTags = hadTrigger ? [] : getActiveReplacedTags()
        if (canInsertMention) {
          const chk = canInsertMention(tag, undefined, replacedTags)
          if (!chk.ok) {
            onBlocked?.(chk.reason || '已达到素材引用上限')
            setMenuOpen(false)
            triggerRef.current = null
            return
          }
        }
        el.focus()
        const range = getInsertRange()
        if (!range) return

        range.deleteContents()
        // 若通过输入 @关键词 触发菜单并替换为芯片，将撤回基线对齐到输入 @ 前，避免 Ctrl+Z 残留半截 @
        if (hadTrigger) {
          const preClean = serializeNode(el, true)
          let preCaret = preClean.length
          try {
            const prefix = document.createRange()
            prefix.setStart(el, 0)
            prefix.setEnd(range.startContainer, range.startOffset)
            preCaret = serializeNode(prefix.cloneContents(), false).length
          } catch {
            // ignore
          }
          const stack = undoStackRef.current
          if (stack.length >= 2 && stack[stack.length - 2].value === preClean) {
            stack.pop()
            stack[stack.length - 1].caret = preCaret
          } else if (stack.length >= 1) {
            stack[stack.length - 1] = { value: preClean, caret: preCaret }
          }
        }
        // A click inside "movement" should not produce "move<Picture 1>ment".
        if (range.collapsed && range.startContainer.nodeType === Node.TEXT_NODE) {
          const text = range.startContainer as Text
          const offset = range.startOffset
          if (/[A-Za-z0-9]$/.test(text.data.slice(0, offset))) {
            const tail = text.data.slice(offset).match(/^[A-Za-z0-9]+/)?.[0] ?? ''
            range.setStart(text, offset + tail.length)
            range.collapse(true)
            const gap = document.createTextNode(' ')
            range.insertNode(gap)
            range.setStartAfter(gap)
            range.collapse(true)
          }
        }
        const chip = document.createElement('span')
        styleChip(chip, tag)
        range.insertNode(chip)

        const nextSib = chip.nextSibling
        const nextText = nextSib?.nodeType === Node.TEXT_NODE ? (nextSib as Text).data : ''
        const needsTrailingSpace = !nextText || !/^[\s,，。；;！!？?、)）\]】]/.test(nextText)
        if (needsTrailingSpace) {
          const sp = document.createTextNode(' ')
          chip.after(sp)
          const sel = window.getSelection()
          if (sel) {
            const after = document.createRange()
            after.setStart(sp, 1)
            after.collapse(true)
            sel.removeAllRanges()
            sel.addRange(after)
            savedRangeRef.current = after.cloneRange()
          }
        } else {
          placeCaretAfterNode(chip)
        }

        ensureTrailingSentinelBr(el)
        setMenuOpen(false)
        setMenuFilter('')
        emitChange(true)

        const found = findMentionForTag(tag).item
        if (found) onSelectMention?.(found)
      },
      [canInsertMention, getActiveReplacedTags, onBlocked, styleChip, emitChange, findMentionForTag, onSelectMention]
    )

    const insertTextAtCursor = useCallback(
      (text: string) => {
        if (!text) return
        const replacedTags = getActiveReplacedTags()
        const chk = checkTextTagsAllowed(text, replacedTags)
        if (!chk.ok) {
          onBlocked?.(chk.reason || '已达到素材引用上限')
          setMenuOpen(false)
          return
        }
        const trimmed = text.trim()
        if (/^<(Picture|Video|Audio)\s+\d+\s*>$/i.test(trimmed)) {
          insertTagAtCaret(trimmed)
          return
        }
        const el = editorRef.current
        if (!el) return
        el.focus()
        const range = getInsertRange()
        if (!range) return

        range.deleteContents()
        const frag = buildFragmentFromText(text)
        const lastInserted = frag.lastChild
        range.insertNode(frag)
        if (lastInserted) placeCaretAfterNode(lastInserted)
        ensureTrailingSentinelBr(el)
        setMenuOpen(false)
        emitChange(true)
      },
      [checkTextTagsAllowed, getActiveReplacedTags, onBlocked, insertTagAtCaret, buildFragmentFromText, emitChange]
    )

    const appendQuickPhrase = useCallback(
      (text: string) => {
        const el = editorRef.current
        if (!el || !text) return
        const cur = serializeNode(el, true).trim()
        if (cur.includes(text)) return
        const prefix = cur.length > 0 ? '，' : ''
        insertTextAtCursor(prefix + text)
      },
      [insertTextAtCursor]
    )

    useImperativeHandle(
      ref,
      () => ({
        insertTag: insertTagAtCaret,
        insertTextAtCursor,
        focus: () => editorRef.current?.focus()
      }),
      [insertTagAtCaret, insertTextAtCursor]
    )

    const lastExternalNonceRef = useRef<number>(0)
    useEffect(() => {
      if (externalInsert && externalInsert.nonce !== lastExternalNonceRef.current) {
        lastExternalNonceRef.current = externalInsert.nonce
        insertTagAtCaret(externalInsert.tag)
        onExternalInsertHandled?.()
      }
    }, [externalInsert, insertTagAtCaret, onExternalInsertHandled])

    const checkAtTrigger = () => {
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || !sel.isCollapsed || sel.rangeCount === 0) {
        setMenuOpen(false)
        triggerRef.current = null
        return
      }
      const r = sel.getRangeAt(0)
      if (!el.contains(r.startContainer)) {
        setMenuOpen(false)
        triggerRef.current = null
        return
      }

      let textNode: Text | null = null
      let pos = 0

      if (r.startContainer.nodeType === Node.TEXT_NODE) {
        textNode = r.startContainer as Text
        pos = r.startOffset
      } else if (r.startContainer.nodeType === Node.ELEMENT_NODE && r.startOffset > 0) {
        let candidate: Node | null = r.startContainer.childNodes[r.startOffset - 1] || null
        while (candidate && candidate.nodeType === Node.ELEMENT_NODE && !isMentionChip(candidate) && candidate.nodeName !== 'BR') {
          candidate = candidate.lastChild
        }
        if (candidate && candidate.nodeType === Node.TEXT_NODE) {
          textNode = candidate as Text
          pos = textNode.data.length
        }
      }

      if (!textNode) {
        setMenuOpen(false)
        triggerRef.current = null
        return
      }

      const before = textNode.data.slice(0, pos)
      const atIdx = Math.max(before.lastIndexOf('@'), before.lastIndexOf('＠'))
      if (atIdx >= 0) {
        const prevChar = atIdx > 0 ? before[atIdx - 1] : ''
        const between = before.slice(atIdx + 1)
        const looksLikeEmail = Boolean(prevChar && /[A-Za-z0-9._-]/.test(prevChar))
        if (!looksLikeEmail && !/\s/.test(between) && between.length <= 24) {
          triggerRef.current = { node: textNode, atOffset: atIdx, endOffset: pos }
          setMenuFilter(between)
          setActiveIdx(0)
          setMenuOpen(true)
          return
        }
      }
      triggerRef.current = null
      setMenuOpen(false)
    }

    const findAdjacentChip = (direction: 'backward' | 'forward'): { chip: HTMLSpanElement; cleanNode?: Text } | null => {
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || !sel.isCollapsed || sel.rangeCount === 0) return null
      const range = sel.getRangeAt(0)
      if (!el.contains(range.startContainer)) return null

      const container = range.startContainer
      const offset = range.startOffset

      if (container === el || container.nodeType === Node.ELEMENT_NODE) {
        const children = container.childNodes
        if (direction === 'backward' && offset > 0) {
          let prev: Node | null = children[offset - 1]
          while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue || '').replace(/\u200B/g, '')) {
            prev = prev.previousSibling
          }
          if (isMentionChip(prev)) return { chip: prev }
        }
        if (direction === 'forward' && offset < children.length) {
          let next: Node | null = children[offset]
          while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue || '').replace(/\u200B/g, '')) {
            next = next.nextSibling
          }
          if (isMentionChip(next)) return { chip: next }
        }
        return null
      }

      if (container.nodeType === Node.TEXT_NODE) {
        const textNode = container as Text
        const val = textNode.data
        if (direction === 'backward') {
          if (val.slice(0, offset).replace(/\u200B/g, '').length === 0) {
            let prev: Node | null = textNode.previousSibling
            while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue || '').replace(/\u200B/g, '')) {
              prev = prev.previousSibling
            }
            if (isMentionChip(prev)) return { chip: prev, cleanNode: offset > 0 ? textNode : undefined }
          }
        } else {
          if (val.slice(offset).replace(/\u200B/g, '').length === 0) {
            let next: Node | null = textNode.nextSibling
            while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue || '').replace(/\u200B/g, '')) {
              next = next.nextSibling
            }
            if (isMentionChip(next)) return { chip: next, cleanNode: offset < val.length ? textNode : undefined }
          }
        }
      }
      return null
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
      clearHoverPreview()
      const native = e.nativeEvent
      const recentlyComposed = Math.abs(native.timeStamp - lastCompEndTsRef.current) < 50
      if (isComposingRef.current || native.isComposing || e.keyCode === 229 || recentlyComposed) {
        return
      }

      // 统一接管 Ctrl/Cmd+Z 撤回与 Ctrl+Y / Ctrl+Shift+Z 重做（同时覆盖文本与 @ 引用块）
      if ((e.ctrlKey || e.metaKey) && !e.altKey) {
        const lower = e.key.toLowerCase()
        if (lower === 'z' && !e.shiftKey) {
          e.preventDefault()
          e.stopPropagation()
          performUndo()
          return
        }
        if (lower === 'y' || (lower === 'z' && e.shiftKey)) {
          e.preventDefault()
          e.stopPropagation()
          performRedo()
          return
        }
      }

      if (menuOpen) {
        if (e.key === 'ArrowDown') {
          e.preventDefault()
          setActiveIdx((i) => (filteredMentions.length ? (i + 1) % filteredMentions.length : 0))
          return
        }
        if (e.key === 'ArrowUp') {
          e.preventDefault()
          setActiveIdx((i) =>
            filteredMentions.length ? (i - 1 + filteredMentions.length) % filteredMentions.length : 0
          )
          return
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
          if (filteredMentions.length) {
            e.preventDefault()
            const target = filteredMentions[Math.min(activeIdx, filteredMentions.length - 1)]
            if (target) insertTagAtCaret(target.tag)
            return
          }
        }
        if (e.key === 'Escape') {
          e.preventDefault()
          setMenuOpen(false)
          triggerRef.current = null
          return
        }
      }

      if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault()
        const el = editorRef.current
        const sel = window.getSelection()
        if (!el || !sel || sel.rangeCount === 0) return
        const range = sel.getRangeAt(0)
        if (!el.contains(range.commonAncestorContainer)) return
        range.deleteContents()
        const br = document.createElement('br')
        range.insertNode(br)
        ensureTrailingSentinelBr(el)
        placeCaretAfterNode(br)
        emitChange(true)
        setMenuOpen(false)
        return
      }

      if (e.key === 'Backspace') {
        const el = editorRef.current
        const sel = window.getSelection()
        if (el && sel && !sel.isCollapsed && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0)
          if (el.contains(r.commonAncestorContainer)) {
            const hasSelectedChip = Array.from(
              el.querySelectorAll<HTMLSpanElement>('span[data-mention-tag]')
            ).some((chip) => isChipCoveredByRange(r, chip))
            if (hasSelectedChip) {
              e.preventDefault()
              r.deleteContents()
              r.collapse(true)
              sel.removeAllRanges()
              sel.addRange(r)
              savedRangeRef.current = r.cloneRange()
              ensureTrailingSentinelBr(el)
              emitChange(true)
              syncSelectedChips()
              setMenuOpen(false)
              return
            }
          }
        }
        const adj = findAdjacentChip('backward')
        if (adj) {
          e.preventDefault()
          if (adj.cleanNode) adj.cleanNode.data = adj.cleanNode.data.replace(/^\u200B+/, '')
          const prevSib = adj.chip.previousSibling
          const parent = adj.chip.parentNode
          adj.chip.remove()
          if (prevSib) placeCaretAfterNode(prevSib)
          else if (parent) {
            const sel2 = window.getSelection()
            if (sel2) {
              const r = document.createRange()
              r.setStart(parent, 0)
              r.collapse(true)
              sel2.removeAllRanges()
              sel2.addRange(r)
              savedRangeRef.current = r.cloneRange()
            }
          }
          if (editorRef.current) ensureTrailingSentinelBr(editorRef.current)
          emitChange(true)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
      } else if (e.key === 'Delete') {
        const el = editorRef.current
        const sel = window.getSelection()
        if (el && sel && !sel.isCollapsed && sel.rangeCount > 0) {
          const r = sel.getRangeAt(0)
          if (el.contains(r.commonAncestorContainer)) {
            const hasSelectedChip = Array.from(
              el.querySelectorAll<HTMLSpanElement>('span[data-mention-tag]')
            ).some((chip) => isChipCoveredByRange(r, chip))
            if (hasSelectedChip) {
              e.preventDefault()
              r.deleteContents()
              r.collapse(true)
              sel.removeAllRanges()
              sel.addRange(r)
              savedRangeRef.current = r.cloneRange()
              ensureTrailingSentinelBr(el)
              emitChange(true)
              syncSelectedChips()
              setMenuOpen(false)
              return
            }
          }
        }
        const adj = findAdjacentChip('forward')
        if (adj) {
          e.preventDefault()
          if (adj.cleanNode) adj.cleanNode.data = adj.cleanNode.data.replace(/\u200B+$/, '')
          const nextSib = adj.chip.nextSibling
          const prevSib = adj.chip.previousSibling
          const parent = adj.chip.parentNode
          adj.chip.remove()
          if (prevSib) placeCaretAfterNode(prevSib)
          else if (nextSib) placeCaretBeforeNode(nextSib)
          else if (parent) {
            const sel2 = window.getSelection()
            if (sel2) {
              const r = document.createRange()
              r.setStart(parent, 0)
              r.collapse(true)
              sel2.removeAllRanges()
              sel2.addRange(r)
              savedRangeRef.current = r.cloneRange()
            }
          }
          if (editorRef.current) ensureTrailingSentinelBr(editorRef.current)
          emitChange(true)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
      } else if (e.key === 'ArrowLeft' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const el = editorRef.current
        const sel = window.getSelection()
        if (el && sel && sel.focusNode && el.contains(sel.focusNode)) {
          let chip: HTMLSpanElement | null = null
          const fNode = sel.focusNode
          const fOff = sel.focusOffset
          if (fNode.nodeType === Node.ELEMENT_NODE && fOff > 0) {
            const prev = fNode.childNodes[fOff - 1]
            if (isMentionChip(prev)) chip = prev
          } else if (fNode.nodeType === Node.TEXT_NODE && fOff === 0) {
            let prev: Node | null = fNode.previousSibling
            while (prev && prev.nodeType === Node.TEXT_NODE && !(prev.nodeValue || '').replace(/\u200B/g, '')) {
              prev = prev.previousSibling
            }
            if (isMentionChip(prev)) chip = prev
          }
          if (chip && chip.parentNode) {
            const idx = getChildIndex(chip)
            if (idx >= 0) {
              e.preventDefault()
              sel.extend(chip.parentNode, idx)
              saveSelection()
              syncSelectedChips()
              setMenuOpen(false)
              return
            }
          }
        }
      } else if (e.key === 'ArrowRight' && e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const el = editorRef.current
        const sel = window.getSelection()
        if (el && sel && sel.focusNode && el.contains(sel.focusNode)) {
          let chip: HTMLSpanElement | null = null
          const fNode = sel.focusNode
          const fOff = sel.focusOffset
          if (fNode.nodeType === Node.ELEMENT_NODE && fOff < fNode.childNodes.length) {
            const next = fNode.childNodes[fOff]
            if (isMentionChip(next)) chip = next
          } else if (fNode.nodeType === Node.TEXT_NODE && fOff === (fNode as Text).data.length) {
            let next: Node | null = fNode.nextSibling
            while (next && next.nodeType === Node.TEXT_NODE && !(next.nodeValue || '').replace(/\u200B/g, '')) {
              next = next.nextSibling
            }
            if (isMentionChip(next)) chip = next
          }
          if (chip && chip.parentNode) {
            const idx = getChildIndex(chip)
            if (idx >= 0) {
              e.preventDefault()
              sel.extend(chip.parentNode, idx + 1)
              saveSelection()
              syncSelectedChips()
              setMenuOpen(false)
              return
            }
          }
        }
      } else if (e.key === 'ArrowLeft' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const single = getSingleSelectedChip()
        if (single) {
          e.preventDefault()
          placeCaretBeforeNode(single)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
        const adj = findAdjacentChip('backward')
        if (adj) {
          e.preventDefault()
          placeCaretBeforeNode(adj.chip)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
      } else if (e.key === 'ArrowRight' && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        const single = getSingleSelectedChip()
        if (single) {
          e.preventDefault()
          placeCaretAfterNode(single)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
        const adj = findAdjacentChip('forward')
        if (adj) {
          e.preventDefault()
          placeCaretAfterNode(adj.chip)
          syncSelectedChips()
          setMenuOpen(false)
          return
        }
      }
    }

    const handlePaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
      e.preventDefault()
      const plain = e.clipboardData.getData('text/plain')
      if (!plain) return
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      if (!el.contains(range.commonAncestorContainer)) return
      const replacedTags = extractTagsInRange(range)
      const chk = checkTextTagsAllowed(plain, replacedTags)
      if (!chk.ok) {
        onBlocked?.(chk.reason || '粘贴内容包含的新引用将超出当前分镜上限')
        return
      }
      range.deleteContents()
      const frag = buildFragmentFromText(plain)
      const lastInserted = frag.lastChild
      range.insertNode(frag)
      if (lastInserted) {
        if (lastInserted.nodeType === Node.TEXT_NODE) {
          const r = document.createRange()
          r.setStart(lastInserted, (lastInserted as Text).data.length)
          r.collapse(true)
          sel.removeAllRanges()
          sel.addRange(r)
          savedRangeRef.current = r.cloneRange()
        } else {
          placeCaretAfterNode(lastInserted)
        }
      }
      ensureTrailingSentinelBr(el)
      emitChange(true)
      checkAtTrigger()
    }

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
      // 文件拖放交由外层工作台处理；文本/HTML 拖放统一纯文本净化并校验 @ 引用上限
      if (e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
      const plain = e.dataTransfer?.getData('text/plain') || ''
      if (!plain) return
      const el = editorRef.current
      if (!el) return
      let dropRange: Range | null = null
      const docWithCaret = document as Document & {
        caretRangeFromPoint?: (x: number, y: number) => Range | null
        caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null
      }
      if (typeof docWithCaret.caretRangeFromPoint === 'function') {
        dropRange = docWithCaret.caretRangeFromPoint(e.clientX, e.clientY)
      } else if (typeof docWithCaret.caretPositionFromPoint === 'function') {
        const pos = docWithCaret.caretPositionFromPoint(e.clientX, e.clientY)
        if (pos) {
          const r = document.createRange()
          r.setStart(pos.offsetNode, pos.offset)
          r.collapse(true)
          dropRange = r
        }
      }
      if (!dropRange || !el.contains(dropRange.commonAncestorContainer)) {
        dropRange = getInsertRange()
      }
      if (!dropRange) return
      const chk = checkTextTagsAllowed(plain, extractTagsInRange(dropRange))
      if (!chk.ok) {
        onBlocked?.(chk.reason || '拖入内容包含的新引用将超出当前分镜上限')
        return
      }
      el.focus()
      dropRange.deleteContents()
      const frag = buildFragmentFromText(plain)
      const lastInserted = frag.lastChild
      dropRange.insertNode(frag)
      if (lastInserted) {
        if (lastInserted.nodeType === Node.TEXT_NODE) {
          const sel = window.getSelection()
          if (sel) {
            const r = document.createRange()
            r.setStart(lastInserted, (lastInserted as Text).data.length)
            r.collapse(true)
            sel.removeAllRanges()
            sel.addRange(r)
            savedRangeRef.current = r.cloneRange()
          }
        } else {
          placeCaretAfterNode(lastInserted)
        }
      }
      ensureTrailingSentinelBr(el)
      emitChange(true)
      checkAtTrigger()
      syncSelectedChips()
    }

    const handleCopyOrCut = (e: React.ClipboardEvent<HTMLDivElement>, isCut: boolean) => {
      const el = editorRef.current
      const sel = window.getSelection()
      if (!el || !sel || sel.isCollapsed || sel.rangeCount === 0) return
      const range = sel.getRangeAt(0)
      if (!el.contains(range.commonAncestorContainer)) return
      const serialized = serializeNode(range.cloneContents(), false)
      e.preventDefault()
      e.clipboardData.setData('text/plain', serialized)
      if (isCut) {
        range.deleteContents()
        ensureTrailingSentinelBr(el)
        emitChange(true)
        saveSelection()
        setMenuOpen(false)
      }
    }

    const showHoverForChip = (chip: HTMLSpanElement) => {
      if (!chip.isConnected) {
        clearHoverPreview()
        return
      }
      const tag = chip.getAttribute('data-mention-tag')
      if (!tag) return
      const { kind, item } = findMentionForTag(tag)
      if (!item || (kind !== 'image' && kind !== 'video')) return
      const previewSrc = kind === 'image' ? item.thumbUrl || item.mediaUrl : item.mediaUrl || item.thumbUrl
      if (!previewSrc) return

      const rect = chip.getBoundingClientRect()
      const vw = window.innerWidth || 1280
      const vh = window.innerHeight || 800
      const rawLeft = rect.left + rect.width / 2 - HOVER_CARD_WIDTH / 2
      const left = Math.max(12, Math.min(vw - HOVER_CARD_WIDTH - 12, rawLeft))
      const placement: 'top' | 'bottom' = rect.top >= HOVER_CARD_EST_HEIGHT + 16 ? 'top' : 'bottom'

      setHoverPreview(
        placement === 'top'
          ? { item, left, bottom: Math.max(12, vh - rect.top + 10), placement }
          : { item, left, top: Math.min(vh - 120, rect.bottom + 10), placement }
      )
    }

    const handleMouseOver = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null
      const chip = target?.closest?.('span[data-mention-tag]') as HTMLSpanElement | null
      if (!chip || !editorRef.current?.contains(chip)) {
        if (activeHoverChipRef.current) clearHoverPreview()
        return
      }
      if (chip === activeHoverChipRef.current) return
      const tag = chip.getAttribute('data-mention-tag')
      if (!tag) return
      const { kind, item } = findMentionForTag(tag)
      if (!item || (kind !== 'image' && kind !== 'video')) {
        clearHoverPreview()
        return
      }
      const src = kind === 'image' ? item.thumbUrl || item.mediaUrl : item.mediaUrl || item.thumbUrl
      if (!src) {
        clearHoverPreview()
        return
      }
      clearHoverPreview()
      activeHoverChipRef.current = chip
      hoverTimerRef.current = window.setTimeout(() => {
        hoverTimerRef.current = null
        if (activeHoverChipRef.current === chip) showHoverForChip(chip)
      }, 65)
    }

    const handleMouseOut = (e: React.MouseEvent<HTMLDivElement>) => {
      if (!activeHoverChipRef.current) return
      const nextChip = (e.relatedTarget as HTMLElement | null)?.closest?.('span[data-mention-tag]') as HTMLSpanElement | null
      if (nextChip && nextChip === activeHoverChipRef.current) return
      clearHoverPreview()
    }

    const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
      clearHoverPreview()
      const target = e.target as HTMLElement | null
      const chip = target?.closest?.('span[data-mention-tag]') as HTMLSpanElement | null
      if (!chip || !editorRef.current?.contains(chip)) {
        chipPointerDownRef.current = null
        return
      }
      if (e.button === 0) {
        // 记录落点但不阻止原生拖拽框选，若松手时无拖拽偏移则整块选中该 @ 芯片
        chipPointerDownRef.current = { chip, x: e.clientX, y: e.clientY }
        setMenuOpen(false)
      }
    }

    const handleMouseUp = (e: React.MouseEvent<HTMLDivElement>) => {
      const down = chipPointerDownRef.current
      chipPointerDownRef.current = null
      if (down && down.chip.isConnected && editorRef.current?.contains(down.chip)) {
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y)
        if (moved < 5) {
          const sel = window.getSelection()
          if (e.shiftKey && sel && sel.rangeCount > 0 && editorRef.current.contains(sel.anchorNode)) {
            const parent = down.chip.parentNode
            const idx = getChildIndex(down.chip)
            if (parent && idx >= 0) {
              sel.extend(parent, idx + 1)
              saveSelection()
              syncSelectedChips()
              return
            }
          }
          selectChipNode(down.chip)
          return
        }
      }
      saveSelection()
      syncSelectedChips()
    }

    const handleDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
      const target = e.target as HTMLElement | null
      const chip = target?.closest?.('span[data-mention-tag]') as HTMLSpanElement | null
      if (!chip || !editorRef.current?.contains(chip)) return
      const tag = chip.getAttribute('data-mention-tag')
      if (!tag) return
      const { kind, item } = findMentionForTag(tag)
      if (!item || (kind !== 'image' && kind !== 'video')) return
      const src = item.mediaUrl || item.thumbUrl
      if (!src) return
      e.preventDefault()
      clearHoverPreview()
      openMediaLightbox({
        id: item.id,
        url: src,
        kind,
        title: item.alias || item.displayLabel,
        badge: `${item.displayLabel} · ${item.scope === 'shared' ? '剧组共享' : '本镜参考'}`,
        downloadName: item.fileName || item.comfyName || item.relPath
      })
    }

    const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return
      e.preventDefault()
      const startY = e.clientY
      const startH = editorHeight
      setResizing(true)

      const onMove = (ev: PointerEvent) => {
        const next = Math.max(
          computedMinHeight,
          Math.min(maxHeightProp, Math.round(startH + (ev.clientY - startY)))
        )
        setEditorHeight(next)
      }
      const onUp = () => {
        setResizing(false)
        cleanup()
      }
      const cleanup = () => {
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
        window.removeEventListener('pointercancel', onUp)
        if (resizeCleanupRef.current === cleanup) resizeCleanupRef.current = null
      }

      resizeCleanupRef.current?.()
      resizeCleanupRef.current = cleanup
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
      window.addEventListener('pointercancel', onUp)
    }

    const previewMediaSrc = hoverPreview
      ? hoverPreview.item.kind === 'image'
        ? hoverPreview.item.thumbUrl || hoverPreview.item.mediaUrl || ''
        : hoverPreview.item.mediaUrl || hoverPreview.item.thumbUrl || ''
      : ''

    return (
      <div ref={rootRef} className="relative flex flex-col gap-2.5">
        <div
          ref={editorBoxRef}
          className={cn(
            'relative overflow-hidden rounded-xl border border-[var(--studio-border-strong)] bg-[var(--studio-surface-2)]/45 transition-colors focus-within:border-[var(--studio-accent)] focus-within:bg-[var(--studio-surface)]',
            resizing && 'border-[var(--studio-accent)] ring-1 ring-blue-500/20'
          )}
        >
          <div
            ref={editorRef}
            contentEditable
            suppressContentEditableWarning
            role="textbox"
            aria-multiline="true"
            spellCheck={false}
            data-placeholder={placeholder}
            style={
              controlledHeight !== undefined
                ? { height: `${controlledHeight}px` }
                : resizable
                  ? { height: `${editorHeight}px` }
                  : { minHeight: computedMinHeight }
            }
            onBeforeInput={(e) => {
              const inputType = (e.nativeEvent as InputEvent).inputType
              if (inputType === 'historyUndo') {
                e.preventDefault()
                performUndo()
              } else if (inputType === 'historyRedo') {
                e.preventDefault()
                performRedo()
              }
            }}
            onInput={(e) => {
              clearHoverPreview()
              if (isComposingRef.current || (e.nativeEvent as InputEvent).isComposing) {
                return
              }
              saveSelection()
              if (editorRef.current) ensureTrailingSentinelBr(editorRef.current)
              emitChange()
              checkAtTrigger()
              syncSelectedChips()
            }}
            onKeyUp={(e) => {
              saveSelection()
              syncSelectedChips()
              if (isComposingRef.current) return
              if (['ArrowUp', 'ArrowDown', 'Enter', 'Tab', 'Escape'].includes(e.key)) return
              checkAtTrigger()
            }}
            onMouseUp={handleMouseUp}
            onMouseDown={handleMouseDown}
            onMouseOver={handleMouseOver}
            onMouseOut={handleMouseOut}
            onMouseLeave={clearHoverPreview}
            onDoubleClick={handleDoubleClick}
            onScroll={clearHoverPreview}
            onBlur={(e) => {
              saveSelection()
              clearHoverPreview()
              clearSelectedChipStyles()
              const nextFocus = e.relatedTarget as Node | null
              if (
                !nextFocus ||
                (!menuPortalRef.current?.contains(nextFocus) && !rootRef.current?.contains(nextFocus))
              ) {
                setMenuOpen(false)
                triggerRef.current = null
              }
            }}
            onKeyDown={handleKeyDown}
            onPaste={handlePaste}
            onDrop={handleDrop}
            onCopy={(e) => handleCopyOrCut(e, false)}
            onCut={(e) => handleCopyOrCut(e, true)}
            onCompositionStart={() => {
              isComposingRef.current = true
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false
              lastCompEndTsRef.current = e.nativeEvent.timeStamp
              if (editorRef.current) ensureTrailingSentinelBr(editorRef.current)
              emitChange()
              checkAtTrigger()
              syncSelectedChips()
              if (pendingExternalValueRef.current !== null) {
                const pending = pendingExternalValueRef.current
                pendingExternalValueRef.current = null
                const el = editorRef.current
                if (el && pending !== lastEmittedRef.current && pending !== serializeNode(el, true)) {
                  lastEmittedRef.current = pending
                  const prevCaret = getLogicalCaretOffset(el)
                  rebuildDomFromValue(pending)
                  if (prevCaret !== null) {
                    const restored = restoreLogicalCaretOffset(el, Math.min(prevCaret, pending.length))
                    if (restored) savedRangeRef.current = restored.cloneRange()
                  }
                  syncSelectedChips()
                }
              }
            }}
            className={cn(
              'mention-editor w-full overflow-y-auto text-foreground outline-none whitespace-pre-wrap break-words',
              !resizable && controlledHeight === undefined && 'max-h-[260px]',
              compact ? 'px-3 py-2.5 text-[13.5px] leading-[1.65]' : 'px-4 py-3.5 text-[15.5px] leading-[1.72]'
            )}
          />

          {(showMentionButton || !compact) && (
            <div
              className={cn(
                'flex items-center justify-between border-t border-[var(--studio-border)] bg-[var(--studio-surface-2)]/50 px-2.5 py-1.5',
                !resizable && 'rounded-b-xl'
              )}
            >
              <div className="flex items-center gap-1">
                {showMentionButton && (
                  <Button
                    type="button"
                    variant="ghost"
                    size={compact ? 'xs' : 'sm'}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      triggerRef.current = null
                      setMenuFilter('')
                      setActiveIdx(0)
                      setMenuOpen((o) => !o)
                    }}
                  >
                    <AtSign className="text-emerald-600 dark:text-emerald-400" />
                    引用素材
                  </Button>
                )}
              </div>
              <span className="px-1.5 text-xs text-muted-foreground tabular-nums">{(value || '').length} 字</span>
            </div>
          )}

          {resizable && (
            <div
              onPointerDown={startResize}
              onDoubleClick={() => setEditorHeight(initialResizableHeight)}
              title="上下拖动调整输入框高度（双击重置）"
              className="group flex h-4 shrink-0 cursor-ns-resize select-none items-center justify-center border-t border-[var(--studio-border)]/55 bg-[var(--studio-surface-2)]/40 transition-colors hover:bg-[var(--studio-surface-3)]/70"
            >
              <span
                className={cn(
                  'h-1 w-9 rounded-full transition-colors',
                  resizing
                    ? 'bg-[var(--studio-accent)]'
                    : 'bg-[var(--studio-border-strong)] group-hover:bg-[var(--studio-accent)]/80'
                )}
              />
            </div>
          )}

          {/* @ 资产弹出菜单（Portal 到 body，智能上下视口翻转，永不被滚动容器裁剪或遮挡） */}
          {menuOpen &&
            menuPos &&
            typeof document !== 'undefined' &&
            createPortal(
              <div
                ref={menuPortalRef}
                tabIndex={-1}
                role="listbox"
                aria-label="选择要引用的素材"
                onBlur={(e) => {
                  const nextFocus = e.relatedTarget as Node | null
                  if (
                    !nextFocus ||
                    (!menuPortalRef.current?.contains(nextFocus) && !rootRef.current?.contains(nextFocus))
                  ) {
                    setMenuOpen(false)
                    triggerRef.current = null
                  }
                }}
                style={{
                  left: menuPos.left,
                  width: menuPos.width,
                  ...(menuPos.top !== undefined ? { top: menuPos.top } : {}),
                  ...(menuPos.bottom !== undefined ? { bottom: menuPos.bottom } : {}),
                  transformOrigin: menuPos.placement === 'top' ? 'bottom center' : 'top center'
                }}
                className="fixed z-[150] rounded-xl border border-[var(--studio-border-strong)] bg-[var(--popover)] text-popover-foreground shadow-2xl overflow-hidden outline-none animate-in fade-in-0 zoom-in-95 duration-120"
              >
                <div className="flex items-center justify-between border-b border-[var(--studio-border)] px-3.5 py-2 text-xs font-semibold text-muted-foreground">
                  <span>选择要引用的素材</span>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setMenuOpen(false)
                      triggerRef.current = null
                    }}
                    className="text-muted-foreground hover:text-foreground cursor-pointer"
                  >
                    关闭
                  </button>
                </div>
                {filteredMentions.length === 0 ? (
                  <div className="px-3.5 py-6 text-center text-[13px] text-muted-foreground">
                    {emptyMentionsText}
                  </div>
                ) : (
                  <div
                    ref={menuListRef}
                    style={{ maxHeight: menuPos.maxListHeight }}
                    className="overflow-y-auto overscroll-contain p-1.5"
                  >
                    {filteredMentions.map((item, idx) => {
                      const check = canInsertMention
                        ? canInsertMention(item.tag, undefined, triggerRef.current ? [] : getActiveReplacedTags())
                        : { ok: true }
                      return (
                        <button
                          key={`${item.kind}:${item.slotNumber}`}
                          data-mention-idx={idx}
                          type="button"
                          title={!check.ok ? check.reason : item.displayLabel}
                          onMouseEnter={() => setActiveIdx(idx)}
                          onMouseDown={(e) => {
                            e.preventDefault()
                            insertTagAtCaret(item.tag)
                          }}
                          className={cn(
                            'w-full flex items-center gap-3 px-2.5 py-2 rounded-lg text-left transition-colors',
                            !check.ok
                              ? 'cursor-not-allowed opacity-50'
                              : idx === activeIdx
                                ? 'bg-blue-500/12 text-foreground cursor-pointer'
                                : 'text-foreground hover:bg-[var(--studio-surface-2)] cursor-pointer'
                          )}
                        >
                          {item.thumbUrl ? (
                            <div className="size-9 shrink-0 overflow-hidden rounded-lg border border-[var(--studio-border)] bg-[var(--studio-surface-2)]">
                              <StudioImage
                                src={item.thumbUrl}
                                fallbackSrc={item.kind === 'image' ? item.mediaUrl || null : null}
                                compact
                                alt=""
                                draggable={false}
                                className="size-full object-cover"
                              />
                            </div>
                          ) : (
                            <div className="size-9 rounded-lg bg-[var(--studio-surface-2)] flex items-center justify-center shrink-0">
                              {item.kind === 'video' ? (
                                <Video className="size-4.5 text-sky-500" />
                              ) : item.kind === 'audio' ? (
                                <Music className="size-4.5 text-amber-500" />
                              ) : (
                                <ImageIcon className="size-4.5 text-emerald-500" />
                              )}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="text-[13.5px] font-medium truncate">{item.pickerLabel}</div>
                            <div className="text-xs text-muted-foreground">
                              {item.scope === 'shared' ? '剧组共享库' : '本镜专属'}
                              {item.activeNumber ? ` · 生效编号 ${item.activeNumber}` : ''}
                            </div>
                          </div>
                          {!check.ok && (
                            <Badge variant="warning" className="text-[11px]">
                              已达上限
                            </Badge>
                          )}
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>,
              document.body
            )}
        </div>

        {/* Inline Mention Chip Floating Hover Preview (Portaled, pointer-events-none) */}
        {hoverPreview &&
          previewMediaSrc &&
          typeof document !== 'undefined' &&
          createPortal(
            <div
              className="pointer-events-none fixed z-[140] w-[224px] rounded-xl border border-[var(--studio-border-strong)] bg-[var(--popover)] p-1.5 text-popover-foreground shadow-2xl animate-in fade-in-0 zoom-in-95 duration-150"
              style={{
                left: hoverPreview.left,
                ...(hoverPreview.top !== undefined ? { top: hoverPreview.top } : {}),
                ...(hoverPreview.bottom !== undefined ? { bottom: hoverPreview.bottom } : {}),
                transformOrigin: hoverPreview.placement === 'top' ? 'bottom center' : 'top center'
              }}
            >
              <div className="flex max-h-[196px] min-h-[104px] w-full items-center justify-center overflow-hidden rounded-lg bg-black/8 dark:bg-black/45">
                {hoverPreview.item.kind === 'image' ? (
                  <StudioImage
                    src={previewMediaSrc}
                    fallbackSrc={hoverPreview.item.mediaUrl || null}
                    compact
                    alt={hoverPreview.item.displayLabel}
                    className="max-h-[196px] w-full object-contain"
                  />
                ) : (
                  <video
                    src={previewMediaSrc}
                    muted
                    autoPlay
                    loop
                    playsInline
                    className="max-h-[196px] w-full object-contain"
                  />
                )}
              </div>
              <div className="mt-1.5 flex items-center justify-between gap-1.5 px-1 pb-0.5">
                <span className="truncate text-xs font-semibold text-foreground">
                  {hoverPreview.item.displayLabel}
                </span>
                <Badge
                  variant={hoverPreview.item.scope === 'shared' ? 'success' : 'secondary'}
                  className="px-1.5 py-0 text-[10.5px]"
                >
                  {hoverPreview.item.scope === 'shared' ? '公共' : '本镜'}
                </Badge>
              </div>
            </div>,
            document.body
          )}

        {/* 运镜快捷芯片 */}
        {showCameraChips && (
          <div className="flex flex-wrap gap-1.5">
            {DIRECTOR_CAMERA_CHIPS.map((c) => (
              <button
                key={c.label}
                type="button"
                onClick={() => appendQuickPhrase(c.text)}
                className="rounded-full border border-[var(--studio-border)] bg-[var(--studio-surface-2)]/70 hover:bg-[var(--studio-surface-3)] px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors cursor-pointer"
              >
                + {c.label}
              </button>
            ))}
          </div>
        )}
      </div>
    )
  }
)

MentionPromptEditor.displayName = 'MentionPromptEditor'
