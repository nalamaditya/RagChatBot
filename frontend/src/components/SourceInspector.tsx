import { useEffect, useState } from 'react'
import { ExternalLink, Layers, Loader2, Sparkles, X } from 'lucide-react'
import { api } from '../api'
import type { Citation, SourceChunk, SourceItem } from '../types'
import { SourceIcon, getSourceMeta } from './SourceIcon'

interface Props {
  sourceId: string | null
  highlightChunkId?: string | null
  activeCitation?: Citation | null
  onClose: () => void
}

export function SourceInspector({ sourceId, highlightChunkId, activeCitation, onClose }: Props) {
  const [source, setSource] = useState<SourceItem | null>(null)
  const [chunks, setChunks] = useState<SourceChunk[]>([])
  const [loading, setLoading] = useState(false)
  const [view, setView] = useState<'chunks' | 'full'>('chunks')

  useEffect(() => {
    if (!sourceId) {
      setSource(null)
      setChunks([])
      return
    }
    setLoading(true)
    api
      .getSource(sourceId)
      .then((res) => {
        setSource(res.source)
        setChunks(res.chunks)
      })
      .catch(() => {})
      .finally(() => setLoading(false))
  }, [sourceId])

  useEffect(() => {
    if (!highlightChunkId || loading) return
    const el = document.getElementById(`chunk-${highlightChunkId}`)
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlightChunkId, loading, chunks])

  if (!sourceId) return null

  const meta = source ? getSourceMeta(source.source_type) : null
  const isUrl = source?.origin?.startsWith('http://') || source?.origin?.startsWith('https://')

  return (
    <div className="fixed inset-y-3 right-3 z-40 w-[calc(100%-1.5rem)] max-w-md liquid-glass-strong rounded-3xl flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3.5 border-b border-white/75 flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            {source && <SourceIcon type={source.source_type} className="w-4 h-4 shrink-0" />}
            {meta && (
              <span className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-full border ${meta.bg} ${meta.color}`}>
                {meta.label}
              </span>
            )}
            {source?.has_embeddings && (
              <span className="inline-flex items-center gap-1 text-[10px] text-emerald-700 bg-emerald-500/12 border border-emerald-500/25 px-1.5 py-0.5 rounded-full">
                <Sparkles className="w-2.5 h-2.5" /> Embedded
              </span>
            )}
          </div>
          <h3 className="text-sm font-semibold text-slate-900 truncate">
            {source?.title || activeCitation?.source_title || 'Source Inspector'}
          </h3>
          {source?.group_title && (
            <div className="text-[11px] text-rose-600 mt-0.5 truncate">
              Playlist: {source.group_title}
            </div>
          )}
        </div>
        <button
          onClick={onClose}
          className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {loading ? (
        <div className="flex-1 flex items-center justify-center text-slate-500 text-xs gap-2">
          <Loader2 className="w-4 h-4 animate-spin text-sky-500" /> Loading source content…
        </div>
      ) : source ? (
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {source.source_type === 'youtube' && source.metadata?.thumbnail && (
            <div className="rounded-2xl overflow-hidden border border-white/90 shadow-sm">
              <img src={source.metadata.thumbnail} alt={source.title} className="w-full h-44 object-cover" />
              <div className="p-2.5 bg-white/80 flex items-center justify-between text-[11px] text-slate-700">
                <span className="truncate">
                  {source.metadata.channel || 'YouTube'}
                  {source.metadata.duration_label ? ` · ${source.metadata.duration_label}` : ''}
                </span>
                {activeCitation?.url || isUrl ? (
                  <a
                    href={activeCitation?.url || source.origin}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-rose-600 hover:text-rose-700 font-semibold shrink-0"
                  >
                    {activeCitation?.metadata?.timestamp_label
                      ? `Jump to ${activeCitation.metadata.timestamp_label}`
                      : 'Watch'}
                    <ExternalLink className="w-3 h-3" />
                  </a>
                ) : null}
              </div>
            </div>
          )}

          {source.source_type === 'image' && source.file_path && (
            <div className="rounded-2xl overflow-hidden border border-white/90 bg-white/60">
              <img
                src={`/api/files/${encodeURIComponent(source.file_path)}`}
                alt={source.title}
                className="w-full max-h-64 object-contain"
              />
            </div>
          )}

          {isUrl && source.source_type !== 'youtube' && (
            <a
              href={source.origin}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-between gap-2 px-3 py-2 rounded-2xl bg-white/75 border border-white/90 hover:border-sky-300 text-xs text-sky-700 transition"
            >
              <span className="truncate">{source.origin}</span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>
          )}

          {/* Stats */}
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="p-2 rounded-2xl water-drop">
              <div className="text-sm font-semibold text-slate-900">{source.chunk_count}</div>
              <div className="text-[10px] text-slate-500">Chunks</div>
            </div>
            <div className="p-2 rounded-2xl water-drop">
              <div className="text-sm font-semibold text-slate-900">
                {source.char_count > 1000 ? `${(source.char_count / 1000).toFixed(1)}k` : source.char_count}
              </div>
              <div className="text-[10px] text-slate-500">Chars</div>
            </div>
            <div className="p-2 rounded-2xl water-drop">
              <div className="text-sm font-semibold text-slate-900">
                {source.metadata?.pages || source.metadata?.slides || source.metadata?.language || 'OK'}
              </div>
              <div className="text-[10px] text-slate-500">
                {source.metadata?.pages ? 'Pages' : source.metadata?.slides ? 'Slides' : source.metadata?.language ? 'Lang' : 'Status'}
              </div>
            </div>
          </div>

          {/* Toggle view */}
          <div className="flex gap-1 p-1 rounded-2xl bg-white/55 border border-white/80">
            <button
              onClick={() => setView('chunks')}
              className={`flex-1 py-1.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 transition cursor-pointer ${
                view === 'chunks' ? 'water-drop text-sky-700 font-semibold' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Layers className="w-3.5 h-3.5" /> Indexed Chunks ({chunks.length})
            </button>
            <button
              onClick={() => setView('full')}
              className={`flex-1 py-1.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                view === 'full' ? 'water-drop text-sky-700 font-semibold' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Full Text
            </button>
          </div>

          {view === 'chunks' ? (
            <div className="space-y-2.5">
              {chunks.map((ch) => {
                const isHighlighted = highlightChunkId === ch.id
                return (
                  <div
                    id={`chunk-${ch.id}`}
                    key={ch.id}
                    className={`p-3 rounded-2xl border text-xs leading-relaxed transition ${
                      isHighlighted
                        ? 'bg-sky-50/95 border-sky-400 ring-2 ring-sky-400/25 shadow-md'
                        : 'bg-white/65 border-white/90'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5 text-[10.5px]">
                      <span className="font-semibold text-sky-700">
                        Chunk #{ch.chunk_index + 1}
                        {ch.metadata?.label ? ` · ${ch.metadata.label}` : ''}
                      </span>
                      {ch.metadata?.timestamp_url && (
                        <a
                          href={ch.metadata.timestamp_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-rose-600 hover:text-rose-700 inline-flex items-center gap-0.5 font-medium"
                        >
                          {ch.metadata.timestamp_label || 'Open'} <ExternalLink className="w-2.5 h-2.5" />
                        </a>
                      )}
                    </div>
                    <div className="text-slate-700 whitespace-pre-wrap break-words">{ch.content}</div>
                  </div>
                )
              })}
            </div>
          ) : (
            <pre className="p-3.5 rounded-2xl bg-white/75 border border-white/90 text-xs text-slate-700 whitespace-pre-wrap break-words leading-relaxed font-sans">
              {source.full_text || 'No text available.'}
            </pre>
          )}
        </div>
      ) : (
        <div className="p-6 text-xs text-slate-500">Source not found.</div>
      )}
    </div>
  )
}
