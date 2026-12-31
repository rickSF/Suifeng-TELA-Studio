import React, { useMemo } from 'react'
import { MentionPromptEditor, type MentionPromptEditorProps } from '@pixlab-studio/studio'
import { buildMediaUrl, buildThumbUrl } from '@/shared/lib/telaBridge'
import type { DirectorMentionItem } from '@/shared/types/director'

interface Props extends Omit<MentionPromptEditorProps, 'mentions'> {
  mentions: DirectorMentionItem[]
}

export const DirectorMentionEditor: React.FC<Props> = ({ mentions, ...rest }) => {
  const enrichedMentions = useMemo(
    () =>
      mentions.map((m) => ({
        ...m,
        thumbUrl:
          m.kind === 'audio'
            ? m.thumbUrl
            : m.kind === 'video' && m.thumbUrl
              ? m.thumbUrl
              : m.relPath
                ? buildThumbUrl(m.relPath, null, 240)
                : m.thumbUrl,
        mediaUrl: m.relPath ? buildMediaUrl(m.relPath) : m.thumbUrl,
        fileName: m.relPath
      })),
    [mentions]
  )

  return <MentionPromptEditor mentions={enrichedMentions} {...rest} />
}
