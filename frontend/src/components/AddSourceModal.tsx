import { useRef, useState } from 'react'
import {
  FileText,
  Globe,
  Link2,
  ListVideo,
  Loader2,
  StickyNote,
  Upload,
  X,
  Youtube,
} from 'lucide-react'
import { api } from '../api'

interface Props {
  notebookId: string
  defaultPlaylistMax: number
  hasApiKey: boolean
  onClose: () => void
  onAdded: (message: string) => void
  onOpenSettings: () => void
}

type Tab = 'link' | 'upload' | 'text'

export function AddSourceModal({
  notebookId,
  defaultPlaylistMax,
  hasApiKey,
  onClose,
  onAdded,
  onOpenSettings,
}: Props) {
  const [tab, setTab] = useState<Tab>('link')
  const [url, setUrl] = useState('')
  const [maxVideos, setMaxVideos] = useState(defaultPlaylistMax)
  const [textTitle, setTextTitle] = useState('')
  const [textBody, setTextBody] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const [dragging, setDragging] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fileRef = useRef<HTMLInputElement>(null)

  const trimmedUrl = url.trim().toLowerCase()
  const isPlaylist =
    (trimmedUrl.includes('youtube.com') || trimmedUrl.includes('youtu.be')) &&
    (trimmedUrl.includes('/playlist') || trimmedUrl.includes('list='))
  const isYouTube =
    !isPlaylist && (trimmedUrl.includes('youtube.com') || trimmedUrl.includes('youtu.be'))

  async function submitUrl() {
    if (!url.trim()) {
      setError('Paste a YouTube video, playlist, or web link.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.ingestUrl(notebookId, url.trim(), isPlaylist ? maxVideos : undefined)
      if (res.kind === 'youtube_playlist') {
        onAdded(`Queued ${res.count} videos from playlist "${res.playlist_title}"`)
      } else if (res.kind === 'youtube_video') {
        onAdded('YouTube video queued for transcript indexing')
      } else {
        onAdded('URL queued for extraction & indexing')
      }
      onClose()
    } catch (e: any) {
      setError(e?.message || 'Failed to add URL')
    } finally {
      setBusy(false)
    }
  }

  async function submitFiles() {
    if (!files.length) {
      setError('Select at least one file to upload.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.uploadFiles(notebookId, files)
      onAdded(`Queued ${res.sources.length} file${res.sources.length === 1 ? '' : 's'} for indexing`)
      onClose()
    } catch (e: any) {
      setError(e?.message || 'Upload failed')
    } finally {
      setBusy(false)
    }
  }

  async function submitText() {
    if (!textBody.trim()) {
      setError('Paste some text content first.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.ingestText(notebookId, textTitle.trim(), textBody.trim())
      onAdded('Text note added & indexing')
      onClose()
    } catch (e: any) {
      setError(e?.message || 'Failed to add text')
    } finally {
      setBusy(false)
    }
  }

  function addFiles(list: FileList | null) {
    if (!list) return
    const incoming = Array.from(list)
    setFiles((prev) => [...prev, ...incoming])
    setError('')
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-md p-4">
      <div className="w-full max-w-xl liquid-glass-strong rounded-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/70">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Add Source to Knowledge Base</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              YouTube videos, playlists, URLs, PDFs, Word/PPT/Excel, images, or plain text
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex gap-2 px-5 pt-4">
          {[
            { id: 'link', label: 'Link / YouTube', icon: Link2 },
            { id: 'upload', label: 'Upload Files', icon: Upload },
            { id: 'text', label: 'Paste Text', icon: StickyNote },
          ].map((t) => {
            const Icon = t.icon
            const active = tab === t.id
            return (
              <button
                key={t.id}
                onClick={() => {
                  setTab(t.id as Tab)
                  setError('')
                }}
                className={`flex-1 inline-flex items-center justify-center gap-2 py-2 px-3 rounded-xl text-xs font-medium transition cursor-pointer ${
                  active
                    ? 'bg-[#FFF3B8] text-[#18181B] font-semibold border border-[#F2D55E]'
                    : 'bg-[#F4F5F0] text-zinc-600 border border-[#E9EBE3] hover:bg-[#ECEEE7] hover:text-[#18181B]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                {t.label}
              </button>
            )
          })}
        </div>

        {/* Body */}
        <div className="p-5 space-y-4">
          {!hasApiKey && (
            <div className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-amber-50/85 border border-amber-200/90 text-xs text-amber-800">
              <span>
                Add your <strong>Gemini API key</strong> for image OCR, scanned PDFs, captionless videos & vector embeddings. Keyword search works immediately.
              </span>
              <button
                onClick={() => {
                  onClose()
                  onOpenSettings()
                }}
                className="shrink-0 font-semibold underline hover:text-amber-950 cursor-pointer"
              >
                Settings
              </button>
            </div>
          )}

          {tab === 'link' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  YouTube Video, Playlist, Article, PDF, or Image URL
                </label>
                <div className="relative">
                  <input
                    autoFocus
                    type="url"
                    value={url}
                    onChange={(e) => setUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && !busy && submitUrl()}
                    placeholder="https://youtube.com/watch?v=... or /playlist?list=... or https://..."
                    className="w-full px-3.5 py-2.5 pr-10 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-400/20"
                  />
                  <div className="absolute right-3 top-1/2 -translate-y-1/2">
                    {isPlaylist ? (
                      <ListVideo className="w-4 h-4 text-rose-500" />
                    ) : isYouTube ? (
                      <Youtube className="w-4 h-4 text-rose-500" />
                    ) : (
                      <Globe className="w-4 h-4 text-sky-500" />
                    )}
                  </div>
                </div>
              </div>

              {isPlaylist && (
                <div className="flex items-center justify-between p-3 rounded-2xl bg-rose-50/80 border border-rose-200/80">
                  <div className="text-xs">
                    <div className="font-medium text-rose-800">YouTube Playlist detected</div>
                    <div className="text-rose-600/80 mt-0.5">All accessible videos will be indexed in parallel.</div>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 shrink-0">
                    Max videos:
                    <input
                      type="number"
                      min={1}
                      max={150}
                      value={maxVideos}
                      onChange={(e) => setMaxVideos(Math.max(1, Math.min(150, Number(e.target.value) || 25)))}
                      className="w-16 px-2 py-1 rounded-xl bg-white/90 border border-rose-200 text-center text-xs text-slate-800"
                    />
                  </label>
                </div>
              )}

              <div className="grid grid-cols-3 gap-2 text-[11px] text-slate-600">
                <div className="p-2.5 rounded-2xl bg-white/60 border border-white/80">
                  <div className="text-rose-600 font-semibold mb-0.5">YouTube Video</div>
                  Timestamped captions + AI fallback
                </div>
                <div className="p-2.5 rounded-2xl bg-white/60 border border-white/80">
                  <div className="text-rose-500 font-semibold mb-0.5">Playlist</div>
                  Batch indexes every video inside
                </div>
                <div className="p-2.5 rounded-2xl bg-white/60 border border-white/80">
                  <div className="text-sky-600 font-semibold mb-0.5">Any Web Link</div>
                  Articles, docs, direct PDFs & images
                </div>
              </div>
            </div>
          )}

          {tab === 'upload' && (
            <div className="space-y-3">
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragging(true)
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  addFiles(e.dataTransfer.files)
                }}
                onClick={() => fileRef.current?.click()}
                className={`border-2 border-dashed rounded-3xl p-8 text-center transition cursor-pointer ${
                  dragging
                    ? 'border-sky-400 bg-sky-100/60'
                    : 'border-sky-200/90 bg-white/45 hover:border-sky-400 hover:bg-white/75'
                }`}
              >
                <input
                  ref={fileRef}
                  type="file"
                  multiple
                  className="hidden"
                  accept=".pdf,.docx,.pptx,.xlsx,.xlsm,.csv,.tsv,.txt,.md,.json,.html,.htm,.xml,.py,.js,.ts,.tsx,.jsx,.sql,.log,.png,.jpg,.jpeg,.webp,.gif,.bmp"
                  onChange={(e) => addFiles(e.target.files)}
                />
                <div className="w-12 h-12 rounded-full water-drop flex items-center justify-center mx-auto mb-3">
                  <Upload className="w-5 h-5 text-sky-600" />
                </div>
                <div className="text-sm font-medium text-slate-800">Drop files here or click to browse</div>
                <div className="text-xs text-slate-500 mt-1">
                  PDF, DOCX, PPTX, XLSX, CSV, TXT, MD, HTML, JSON, code & Images (PNG, JPG, WebP…)
                </div>
              </div>

              {files.length > 0 && (
                <div className="max-h-36 overflow-y-auto space-y-1.5 pr-1">
                  {files.map((f, i) => (
                    <div
                      key={`${f.name}-${i}`}
                      className="flex items-center justify-between px-3 py-2 rounded-2xl bg-white/75 border border-white/90 text-xs"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <FileText className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                        <span className="truncate text-slate-800 font-medium">{f.name}</span>
                        <span className="text-slate-500 shrink-0">
                          {(f.size / 1024).toFixed(f.size > 1024 * 1024 ? 0 : 1)} KB
                        </span>
                      </div>
                      <button
                        onClick={() => setFiles((prev) => prev.filter((_, idx) => idx !== i))}
                        className="text-slate-400 hover:text-rose-500 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'text' && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Title (optional)</label>
                <input
                  type="text"
                  value={textTitle}
                  onChange={(e) => setTextTitle(e.target.value)}
                  placeholder="e.g., Meeting notes, Lecture transcript, Research excerpt…"
                  className="w-full px-3.5 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:border-sky-400"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">Content</label>
                <textarea
                  rows={7}
                  value={textBody}
                  onChange={(e) => setTextBody(e.target.value)}
                  placeholder="Paste any article, notes, markdown, transcript, code, or raw text here…"
                  className="w-full px-3.5 py-2.5 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-sm text-slate-800 placeholder-slate-400 focus:outline-none focus:border-sky-400 resize-none"
                />
                <div className="text-right text-[11px] text-slate-500 mt-1">
                  {textBody.length.toLocaleString()} characters
                </div>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-2xl bg-rose-50/90 border border-rose-200 text-xs text-rose-700">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-white/70 bg-white/40">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-2xl text-xs font-medium text-slate-600 hover:bg-white/70 transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            disabled={busy}
            onClick={() => (tab === 'link' ? submitUrl() : tab === 'upload' ? submitFiles() : submitText())}
            className="water-drop-primary inline-flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-semibold text-white disabled:opacity-60 cursor-pointer"
          >
            {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            {busy
              ? 'Processing…'
              : tab === 'link'
              ? isPlaylist
                ? 'Import Playlist'
                : 'Add Link'
              : tab === 'upload'
              ? `Upload${files.length ? ` (${files.length})` : ''}`
              : 'Add Text'}
          </button>
        </div>
      </div>
    </div>
  )
}
