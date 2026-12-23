import {
  FileSpreadsheet,
  FileText,
  Globe,
  Image as ImageIcon,
  Presentation,
  StickyNote,
  Youtube,
} from 'lucide-react'
import type { SourceType } from '../types'

const META: Record<SourceType, { label: string; color: string; bg: string }> = {
  youtube: { label: 'YouTube', color: 'text-rose-600', bg: 'bg-rose-500/10 border-rose-500/25' },
  webpage: { label: 'Web', color: 'text-sky-600', bg: 'bg-sky-500/10 border-sky-500/25' },
  pdf: { label: 'PDF', color: 'text-red-600', bg: 'bg-red-500/10 border-red-500/25' },
  docx: { label: 'DOCX', color: 'text-blue-600', bg: 'bg-blue-500/10 border-blue-500/25' },
  pptx: { label: 'Slides', color: 'text-amber-600', bg: 'bg-amber-500/10 border-amber-500/25' },
  spreadsheet: { label: 'Sheet', color: 'text-emerald-600', bg: 'bg-emerald-500/10 border-emerald-500/25' },
  image: { label: 'Image', color: 'text-purple-600', bg: 'bg-purple-500/10 border-purple-500/25' },
  text: { label: 'Text', color: 'text-slate-600', bg: 'bg-slate-500/10 border-slate-500/25' },
}

export function getSourceMeta(type: SourceType) {
  return META[type] || META.text
}

export function SourceIcon({ type, className = 'w-4 h-4' }: { type: SourceType; className?: string }) {
  const m = getSourceMeta(type)
  const cls = `${className} ${m.color}`
  switch (type) {
    case 'youtube':
      return <Youtube className={cls} />
    case 'webpage':
      return <Globe className={cls} />
    case 'pdf':
    case 'docx':
      return <FileText className={cls} />
    case 'pptx':
      return <Presentation className={cls} />
    case 'spreadsheet':
      return <FileSpreadsheet className={cls} />
    case 'image':
      return <ImageIcon className={cls} />
    default:
      return <StickyNote className={cls} />
  }
}
