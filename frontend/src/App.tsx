import { useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Droplets,
  ExternalLink,
  FolderPlus,
  Globe,
  GraduationCap,
  ImagePlus,
  KeyRound,
  ListChecks,
  ListVideo,
  Loader2,
  MessageSquare,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Scale,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Square,
  StopCircle,
  Trash2,
  X,
} from 'lucide-react'
import { api } from './api'
import { AddSourceModal } from './components/AddSourceModal'
import { MarkdownMessage } from './components/MarkdownMessage'
import { SettingsModal } from './components/SettingsModal'
import { SourceIcon, getSourceMeta } from './components/SourceIcon'
import { SourceInspector } from './components/SourceInspector'
import type { ChatMessage, ChatMode, Citation, Notebook, Settings, SourceItem } from './types'

const MODES: { id: ChatMode; label: string; icon: any; promptHint: string }[] = [
  { id: 'grounded', label: 'Ask', icon: MessageSquare, promptHint: 'Ask anything based on your selected sources…' },
  { id: 'summary', label: 'Summary', icon: BookOpen, promptHint: 'e.g., Summarize all selected sources in detail' },
  { id: 'takeaways', label: 'Takeaways', icon: ListChecks, promptHint: 'e.g., Extract the top key takeaways & facts' },
  { id: 'quiz', label: 'Quiz', icon: GraduationCap, promptHint: 'e.g., Quiz me on the most important concepts' },
  { id: 'compare', label: 'Compare', icon: Scale, promptHint: 'e.g., Compare what these sources say about…' },
]

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [activeNotebookId, setActiveNotebookId] = useState<string>('default')
  const [sources, setSources] = useState<SourceItem[]>([])
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [sidebarOpen, setSidebarOpen] = useState(true)

  // Modals / Drawers
  const [showAddSource, setShowAddSource] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [inspectorSourceId, setInspectorSourceId] = useState<string | null>(null)
  const [inspectorChunkId, setInspectorChunkId] = useState<string | null>(null)
  const [inspectorCitation, setInspectorCitation] = useState<Citation | null>(null)
  const [showNbMenu, setShowNbMenu] = useState(false)
  const [newNbName, setNewNbName] = useState('')
  const [creatingNb, setCreatingNb] = useState(false)

  // Playlist group expand state
  const [collapsedGroups, setCollapsedGroups] = useState<Record<string, boolean>>({})
  const [expandedCitations, setExpandedCitations] = useState<Record<string, boolean>>({})

  // Chat composer
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<ChatMode>('grounded')
  const [webSearch, setWebSearch] = useState(true)
  const [strictGrounding, setStrictGrounding] = useState(false)
  const [pendingImages, setPendingImages] = useState<File[]>([])
  const [streaming, setStreaming] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [streamCitations, setStreamCitations] = useState<Citation[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)

  // Toast
  const [toast, setToast] = useState<string | null>(null)
  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500)
  }

  useEffect(() => {
    api.getSettings().then((s) => {
      setSettings(s)
      setWebSearch(s.web_search ?? true)
      setStrictGrounding(s.strict_grounding ?? false)
    }).catch(() => {})
    api.listNotebooks().then((res) => {
      setNotebooks(res.notebooks)
      if (res.notebooks.length && !res.notebooks.some((n) => n.id === activeNotebookId)) {
        setActiveNotebookId(res.notebooks[0].id)
      }
    }).catch(() => {})
  }, [])

  useEffect(() => {
    if (!activeNotebookId) return
    api.listSources(activeNotebookId).then((r) => setSources(r.sources)).catch(() => {})
    api.listMessages(activeNotebookId).then((r) => setMessages(r.messages)).catch(() => {})
  }, [activeNotebookId])

  const hasProcessing = sources.some((s) => s.status === 'processing')
  useEffect(() => {
    if (!hasProcessing) return
    const timer = setInterval(() => {
      api.listSources(activeNotebookId).then((r) => setSources(r.sources)).catch(() => {})
      api.listNotebooks().then((r) => setNotebooks(r.notebooks)).catch(() => {})
    }, 1500)
    return () => clearInterval(timer)
  }, [hasProcessing, activeNotebookId])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: streaming ? 'auto' : 'smooth' })
  }, [messages.length, streamText, streaming])

  const activeNotebook = notebooks.find((n) => n.id === activeNotebookId)
  const readySources = sources.filter((s) => s.status === 'ready')
  const selectedReadySources = readySources.filter((s) => s.selected)

  const groupedSources = useMemo(() => {
    const groups: { groupId: string; groupTitle: string; items: SourceItem[] }[] = []
    const singles: SourceItem[] = []
    const gMap = new Map<string, { groupId: string; groupTitle: string; items: SourceItem[] }>()

    for (const s of sources) {
      if (s.group_id) {
        if (!gMap.has(s.group_id)) {
          const entry = { groupId: s.group_id, groupTitle: s.group_title || 'Playlist', items: [] as SourceItem[] }
          gMap.set(s.group_id, entry)
          groups.push(entry)
        }
        gMap.get(s.group_id)!.items.push(s)
      } else {
        singles.push(s)
      }
    }
    return { groups, singles }
  }, [sources])

  async function refreshSources() {
    const [sRes, nRes] = await Promise.all([api.listSources(activeNotebookId), api.listNotebooks()])
    setSources(sRes.sources)
    setNotebooks(nRes.notebooks)
  }

  async function handleToggleSource(src: SourceItem) {
    setSources((prev) => prev.map((x) => (x.id === src.id ? { ...x, selected: !src.selected } : x)))
    await api.toggleSource(src.id, !src.selected).catch(() => refreshSources())
  }

  async function handleToggleAll(selected: boolean) {
    setSources((prev) => prev.map((x) => ({ ...x, selected })))
    await api.toggleAllSources(activeNotebookId, selected).catch(() => refreshSources())
  }

  async function handleDeleteSource(id: string) {
    await api.deleteSource(id)
    if (inspectorSourceId === id) setInspectorSourceId(null)
    await refreshSources()
    showToast('Source removed')
  }

  async function handleCreateNotebook() {
    const name = newNbName.trim()
    if (!name) return
    const res = await api.createNotebook(name)
    setNotebooks((prev) => [res.notebook, ...prev])
    setActiveNotebookId(res.notebook.id)
    setNewNbName('')
    setCreatingNb(false)
    setShowNbMenu(false)
    showToast(`Created "${name}"`)
  }

  async function handleDeleteNotebook(id: string) {
    if (notebooks.length <= 1) {
      showToast('Keep at least one notebook')
      return
    }
    await api.deleteNotebook(id)
    const remaining = notebooks.filter((n) => n.id !== id)
    setNotebooks(remaining)
    if (activeNotebookId === id && remaining.length) {
      setActiveNotebookId(remaining[0].id)
    }
    showToast('Notebook deleted')
  }

  async function handleSend(overrideQuestion?: string, overrideMode?: ChatMode) {
    const q = (overrideQuestion ?? question).trim()
    const useMode = overrideMode ?? mode
    if (!q || streaming) return

    setQuestion('')
    const imgs = [...pendingImages]
    setPendingImages([])
    setStreaming(true)
    setStreamText('')
    setStreamCitations([])

    const controller = new AbortController()
    abortRef.current = controller

    try {
      await api.streamChat(
        {
          notebookId: activeNotebookId,
          question: q,
          mode: useMode,
          strictGrounding,
          webSearch: strictGrounding ? false : webSearch,
          images: imgs,
        },
        {
          onUserMessage: (msg) => setMessages((prev) => [...prev, msg]),
          onCitations: (cits) => setStreamCitations(cits),
          onToken: (tok) => setStreamText((prev) => prev + tok),
          onDone: (msg) => {
            setMessages((prev) => [...prev, msg])
            setStreamText('')
            setStreamCitations([])
          },
          onError: (err, msg) => {
            if (msg) setMessages((prev) => [...prev, msg])
            else showToast(`Error: ${err}`)
            setStreamText('')
          },
        },
        controller.signal,
      )
    } catch (e: any) {
      if (e?.name !== 'AbortError') {
        showToast(e?.message || 'Chat failed')
      }
    } finally {
      setStreaming(false)
      abortRef.current = null
    }
  }

  function handleStop() {
    abortRef.current?.abort()
    setStreaming(false)
  }

  function openCitation(c: Citation) {
    if (c.metadata?.is_web && c.url) {
      window.open(c.url, '_blank', 'noopener,noreferrer')
      return
    }
    setInspectorSourceId(c.source_id)
    setInspectorChunkId(c.chunk_id)
    setInspectorCitation(c)
  }

  async function handleClearChat() {
    await api.clearMessages(activeNotebookId)
    setMessages([])
    showToast('Chat cleared')
  }

  const starterPrompts = [
    { label: 'Summarize everything', mode: 'summary' as ChatMode, prompt: 'Give me a comprehensive summary of all selected sources with key citations.' },
    { label: 'Top key takeaways', mode: 'takeaways' as ChatMode, prompt: 'What are the most important takeaways, facts, and insights across these sources?' },
    { label: 'Generate practice quiz', mode: 'quiz' as ChatMode, prompt: 'Create a study guide and practice quiz with an answer key based strictly on these sources.' },
    { label: 'Compare all sources', mode: 'compare' as ChatMode, prompt: 'Compare what the different sources say, including agreements, differences, and gaps.' },
  ]

  return (
    <div className="h-screen w-screen flex liquid-canvas text-slate-800 overflow-hidden p-2.5 gap-2.5">
      {/* Decorative Floating Water Droplets */}
      <div className="droplet-orb w-28 h-28 top-12 left-[26%] opacity-55" />
      <div className="droplet-orb w-20 h-20 bottom-24 right-[14%] opacity-50" style={{ animationDelay: '2.5s' }} />
      <div className="droplet-orb w-14 h-14 top-1/3 right-[8%] opacity-45" style={{ animationDelay: '4.5s' }} />

      {/* Sidebar */}
      <aside
        className={`${
          sidebarOpen ? 'w-80' : 'w-0 opacity-0 pointer-events-none'
        } shrink-0 transition-all duration-200 overflow-hidden liquid-glass rounded-3xl flex flex-col relative z-10`}
      >
        <div className="w-80 flex flex-col h-full">
          {/* Brand + Notebook Switcher */}
          <div className="p-3.5 border-b border-white/75">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-2xl water-drop-primary flex items-center justify-center">
                  <Droplets className="w-4 h-4 text-white" />
                </div>
                <div>
                  <div className="text-sm font-bold tracking-tight text-slate-900 leading-none">OmniRAG</div>
                  <div className="text-[10px] text-slate-500 mt-0.5">Liquid Glass Multimodal RAG</div>
                </div>
              </div>
              <button
                onClick={() => setSidebarOpen(false)}
                title="Collapse sidebar"
                className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            {/* Notebook dropdown */}
            <div className="relative">
              <button
                onClick={() => setShowNbMenu((v) => !v)}
                className="w-full flex items-center justify-between px-3 py-2 rounded-2xl water-drop text-xs cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                  <span className="font-semibold text-slate-800 truncate">{activeNotebook?.name || 'Notebook'}</span>
                </div>
                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              </button>

              {showNbMenu && (
                <div className="absolute left-0 right-0 mt-1.5 z-30 liquid-glass-strong rounded-2xl p-1.5 space-y-1">
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {notebooks.map((nb) => (
                      <div
                        key={nb.id}
                        className={`flex items-center justify-between px-2.5 py-2 rounded-xl text-xs cursor-pointer group transition ${
                          nb.id === activeNotebookId ? 'bg-sky-500/15 text-sky-800' : 'text-slate-700 hover:bg-white/70'
                        }`}
                        onClick={() => {
                          setActiveNotebookId(nb.id)
                          setShowNbMenu(false)
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-semibold">{nb.name}</div>
                          <div className="text-[10px] text-slate-500">
                            {nb.source_count} sources · {nb.total_chunks} chunks
                          </div>
                        </div>
                        {notebooks.length > 1 && (
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              handleDeleteNotebook(nb.id)
                            }}
                            className="opacity-0 group-hover:opacity-100 p-1 text-slate-400 hover:text-rose-500 cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                  <div className="border-t border-white/75 pt-1.5">
                    {creatingNb ? (
                      <div className="flex gap-1">
                        <input
                          autoFocus
                          value={newNbName}
                          onChange={(e) => setNewNbName(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleCreateNotebook()}
                          placeholder="Notebook name…"
                          className="flex-1 px-2.5 py-1.5 rounded-xl bg-white/85 border border-white text-xs text-slate-800 focus:outline-none focus:border-sky-400"
                        />
                        <button
                          onClick={handleCreateNotebook}
                          className="px-2.5 py-1.5 rounded-xl water-drop-primary text-white text-xs font-medium cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setCreatingNb(true)}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-xl text-xs font-medium text-sky-700 hover:bg-sky-500/10 transition cursor-pointer"
                      >
                        <FolderPlus className="w-3.5 h-3.5" /> New Notebook
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Add Source CTA */}
          <div className="p-3 border-b border-white/70 space-y-2">
            <button
              onClick={() => setShowAddSource(true)}
              className="w-full py-2.5 px-3 rounded-2xl water-drop-primary text-white text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add Source
            </button>

            {sources.length > 0 && (
              <div className="flex items-center justify-between text-[11px] text-slate-500 px-1">
                <span>
                  {selectedReadySources.length}/{readySources.length} active for RAG
                </span>
                <div className="flex gap-2">
                  <button onClick={() => handleToggleAll(true)} className="hover:text-sky-700 font-medium cursor-pointer">
                    All
                  </button>
                  <button onClick={() => handleToggleAll(false)} className="hover:text-sky-700 font-medium cursor-pointer">
                    None
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Source List */}
          <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5">
            {sources.length === 0 ? (
              <div className="text-center py-10 px-4">
                <div className="w-11 h-11 rounded-full water-drop flex items-center justify-center mx-auto mb-3 text-sky-600">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div className="text-xs font-semibold text-slate-700">No sources yet</div>
                <p className="text-[11px] text-slate-500 mt-1 leading-relaxed">
                  Add any YouTube video, playlist, web link, PDF, document, spreadsheet, image, or text note.
                </p>
              </div>
            ) : (
              <>
                {groupedSources.groups.map((grp) => {
                  const collapsed = !!collapsedGroups[grp.groupId]
                  const readyCount = grp.items.filter((i) => i.status === 'ready').length
                  return (
                    <div key={grp.groupId} className="rounded-2xl border border-white/80 bg-white/45 overflow-hidden">
                      <button
                        onClick={() => setCollapsedGroups((p) => ({ ...p, [grp.groupId]: !collapsed }))}
                        className="w-full px-2.5 py-2 flex items-center gap-2 hover:bg-white/60 text-left transition cursor-pointer"
                      >
                        {collapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                        )}
                        <ListVideo className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold text-slate-800 truncate">{grp.groupTitle}</div>
                          <div className="text-[10px] text-slate-500">
                            Playlist · {readyCount}/{grp.items.length} ready
                          </div>
                        </div>
                      </button>
                      {!collapsed && (
                        <div className="px-1.5 pb-1.5 space-y-1">
                          {grp.items.map((src) => (
                            <SourceRow
                              key={src.id}
                              source={src}
                              onToggle={() => handleToggleSource(src)}
                              onInspect={() => {
                                setInspectorSourceId(src.id)
                                setInspectorChunkId(null)
                                setInspectorCitation(null)
                              }}
                              onDelete={() => handleDeleteSource(src.id)}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  )
                })}

                {groupedSources.singles.map((src) => (
                  <SourceRow
                    key={src.id}
                    source={src}
                    onToggle={() => handleToggleSource(src)}
                    onInspect={() => {
                      setInspectorSourceId(src.id)
                      setInspectorChunkId(null)
                      setInspectorCitation(null)
                    }}
                    onDelete={() => handleDeleteSource(src.id)}
                  />
                ))}
              </>
            )}
          </div>
        </div>
      </aside>

      {/* Main Chat Panel */}
      <main className="flex-1 flex flex-col min-w-0 h-full liquid-glass rounded-3xl overflow-hidden relative z-10">
        {/* Top Bar */}
        <header className="h-14 shrink-0 px-4 border-b border-white/75 bg-white/35 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <h1 className="text-sm font-semibold text-slate-900 truncate">{activeNotebook?.name || 'OmniRAG'}</h1>
            {strictGrounding ? (
              <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-emerald-500/12 text-emerald-700 border border-emerald-500/25">
                <ShieldCheck className="w-3 h-3" /> Sources Only
              </span>
            ) : (
              <span className="hidden sm:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[10.5px] font-medium bg-sky-500/12 text-sky-700 border border-sky-500/25">
                <Globe className="w-3 h-3" /> {webSearch ? 'Hybrid + Web' : 'Hybrid'}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowSettings(true)}
              className={`water-drop inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-[11px] font-semibold cursor-pointer ${
                settings?.has_api_key ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              <KeyRound className="w-3 h-3" />
              {settings?.has_api_key ? settings.chat_model : 'Add Gemini Key'}
            </button>

            {messages.length > 0 && (
              <button
                onClick={handleClearChat}
                title="Clear conversation"
                className="p-2 rounded-full text-slate-500 hover:text-rose-600 hover:bg-white/70 transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={() => setShowSettings(true)}
              title="Settings"
              className="p-2 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer"
            >
              <SettingsIcon className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Chat Messages */}
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="max-w-3xl mx-auto space-y-6">
            {messages.length === 0 && !streaming ? (
              <div className="pt-8 pb-6 text-center space-y-6">
                <div className="w-16 h-16 rounded-full water-drop flex items-center justify-center mx-auto">
                  <Droplets className="w-7 h-7 text-sky-600" />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <h2 className="text-2xl font-bold text-slate-900 tracking-tight">Ask anything from your sources</h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    Drop YouTube videos, full playlists, web links, PDFs, Word docs, PowerPoints, spreadsheets, images, or plain text — and get accurate, cited answers strictly grounded in your content.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] text-slate-700">
                  {['YouTube Videos', 'Full Playlists', 'Web Links', 'PDF & OCR', 'DOCX / PPTX / XLSX', 'Images (Vision)', 'Plain Text'].map(
                    (badge) => (
                      <span key={badge} className="water-drop px-3 py-1 rounded-full font-medium">
                        {badge}
                      </span>
                    ),
                  )}
                </div>

                {readySources.length === 0 ? (
                  <button
                    onClick={() => setShowAddSource(true)}
                    className="water-drop-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-2xl text-white text-sm font-semibold cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Add Your First Source
                  </button>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left max-w-xl mx-auto pt-2">
                    {starterPrompts.map((sp) => (
                      <button
                        key={sp.label}
                        onClick={() => handleSend(sp.prompt, sp.mode)}
                        className="water-drop p-3.5 rounded-2xl text-left cursor-pointer group"
                      >
                        <div className="text-xs font-semibold text-sky-700 group-hover:text-sky-900">{sp.label}</div>
                        <div className="text-[11px] text-slate-500 mt-1 line-clamp-2">{sp.prompt}</div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <>
                {messages.map((msg) => (
                  <div key={msg.id} className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    {msg.role === 'user' ? (
                      <div className="max-w-[82%] space-y-2">
                        {msg.attachments?.length > 0 && (
                          <div className="flex flex-wrap gap-2 justify-end">
                            {msg.attachments.map((att, i) => (
                              <img
                                key={i}
                                src={att.url}
                                alt={att.name}
                                className="w-28 h-28 object-cover rounded-2xl border border-white shadow-md"
                              />
                            ))}
                          </div>
                        )}
                        <div className="px-4 py-2.5 rounded-3xl rounded-tr-md water-drop-primary text-sm text-white whitespace-pre-wrap leading-relaxed">
                          {msg.content}
                        </div>
                      </div>
                    ) : (
                      <div className="w-full space-y-3">
                        <div className="flex items-start gap-3">
                          <div className="w-8 h-8 rounded-full water-drop flex items-center justify-center shrink-0 mt-0.5">
                            <Sparkles className="w-3.5 h-3.5 text-sky-600" />
                          </div>
                          <div className="flex-1 min-w-0 liquid-glass rounded-3xl rounded-tl-md px-4 py-3.5">
                            <MarkdownMessage
                              content={msg.content}
                              citations={msg.citations || []}
                              onCitationClick={openCitation}
                            />

                            {msg.citations && msg.citations.length > 0 && (
                              <div className="mt-4 pt-3 border-t border-slate-200/80">
                                <button
                                  onClick={() =>
                                    setExpandedCitations((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                                  }
                                  className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-600 hover:text-slate-900 transition cursor-pointer"
                                >
                                  {expandedCitations[msg.id] ? (
                                    <ChevronDown className="w-3.5 h-3.5" />
                                  ) : (
                                    <ChevronRight className="w-3.5 h-3.5" />
                                  )}
                                  {msg.citations.length} source excerpt{msg.citations.length === 1 ? '' : 's'} used
                                </button>

                                {expandedCitations[msg.id] && (
                                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2.5">
                                    {msg.citations.map((c) => {
                                      const sm = getSourceMeta(c.source_type)
                                      return (
                                        <button
                                          key={c.chunk_id}
                                          onClick={() => openCitation(c)}
                                          className="water-drop p-2.5 rounded-2xl text-left cursor-pointer"
                                        >
                                          <div className="flex items-center justify-between gap-1.5 mb-1">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                              <span className="inline-flex items-center justify-center w-4 h-4 rounded-full bg-sky-500/20 text-sky-700 text-[10px] font-bold shrink-0">
                                                {c.number}
                                              </span>
                                              <SourceIcon type={c.source_type} className="w-3 h-3 shrink-0" />
                                              <span className="text-[11px] font-semibold text-slate-800 truncate">
                                                {c.source_title}
                                              </span>
                                            </div>
                                            {c.url && c.url.startsWith('http') && (
                                              <ExternalLink className="w-3 h-3 text-slate-400 shrink-0" />
                                            )}
                                          </div>
                                          <div className="flex items-center gap-1.5 text-[10px] text-slate-500 mb-1">
                                            <span className={sm.color}>{sm.label}</span>
                                            {c.metadata?.timestamp_label && <span>· @{c.metadata.timestamp_label}</span>}
                                            {c.metadata?.page && <span>· Page {c.metadata.page}</span>}
                                            {c.metadata?.slide && <span>· Slide {c.metadata.slide}</span>}
                                            {c.methods?.length > 0 && (
                                              <span className="ml-auto text-slate-400">{c.methods.join(' + ')}</span>
                                            )}
                                          </div>
                                          <div className="text-[11px] text-slate-600 line-clamp-2">{c.excerpt}</div>
                                        </button>
                                      )
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                ))}

                {streaming && (
                  <div className="flex items-start gap-3">
                    <div className="w-8 h-8 rounded-full water-drop flex items-center justify-center shrink-0 mt-0.5">
                      <Sparkles className="w-3.5 h-3.5 text-sky-600 animate-pulse" />
                    </div>
                    <div className="flex-1 min-w-0 liquid-glass rounded-3xl rounded-tl-md px-4 py-3.5 border-sky-300">
                      {streamText ? (
                        <MarkdownMessage
                          content={streamText}
                          citations={streamCitations}
                          onCitationClick={openCitation}
                        />
                      ) : (
                        <div className="flex items-center gap-2 text-xs text-slate-600 animate-pulse-soft">
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
                          Searching {selectedReadySources.length} source{selectedReadySources.length === 1 ? '' : 's'} & generating grounded answer…
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </>
            )}
            <div ref={bottomRef} />
          </div>
        </div>

        {/* Composer */}
        <div className="shrink-0 px-4 pb-4 pt-2 border-t border-white/70 bg-white/35">
          <div className="max-w-3xl mx-auto space-y-2">
            {/* Mode Pills */}
            <div className="flex items-center justify-between gap-2 overflow-x-auto pb-0.5">
              <div className="flex items-center gap-1.5">
                {MODES.map((m) => {
                  const Icon = m.icon
                  const active = mode === m.id
                  return (
                    <button
                      key={m.id}
                      onClick={() => setMode(m.id)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-medium transition cursor-pointer shrink-0 ${
                        active
                          ? 'water-drop text-sky-700 font-semibold'
                          : 'text-slate-600 hover:bg-white/60 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3 h-3" />
                      {m.label}
                    </button>
                  )
                })}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const next = !webSearch
                    setWebSearch(next)
                    if (next) setStrictGrounding(false)
                  }}
                  title="Toggle live Google Search access"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition cursor-pointer ${
                    webSearch && !strictGrounding
                      ? 'water-drop text-sky-700 font-semibold'
                      : 'text-slate-500 hover:bg-white/60 hover:text-slate-800'
                  }`}
                >
                  <Globe className="w-3 h-3" />
                  Web
                </button>
                <button
                  type="button"
                  onClick={() => setStrictGrounding((v) => !v)}
                  title="Toggle between Hybrid (sources + AI/web) and Sources-Only mode"
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-medium transition cursor-pointer ${
                    strictGrounding
                      ? 'water-drop text-emerald-700 font-semibold'
                      : 'text-slate-500 hover:bg-white/60 hover:text-slate-800'
                  }`}
                >
                  <ShieldCheck className="w-3 h-3" />
                  {strictGrounding ? 'Sources only' : 'Hybrid'}
                </button>
              </div>
            </div>

            {pendingImages.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {pendingImages.map((f, i) => (
                  <div key={i} className="relative group">
                    <img
                      src={URL.createObjectURL(f)}
                      alt={f.name}
                      className="w-14 h-14 object-cover rounded-2xl border border-white shadow-sm"
                    />
                    <button
                      onClick={() => setPendingImages((prev) => prev.filter((_, idx) => idx !== i))}
                      className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full bg-rose-500 text-white flex items-center justify-center cursor-pointer shadow"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Input box */}
            <div className="flex items-end gap-2 p-2 rounded-3xl bg-white/80 border border-white shadow-sm focus-within:border-sky-400 focus-within:ring-2 focus-within:ring-sky-400/20 transition">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  if (e.target.files) setPendingImages((p) => [...p, ...Array.from(e.target.files!)])
                  e.target.value = ''
                }}
              />
              <button
                type="button"
                onClick={() => imageInputRef.current?.click()}
                title="Attach an image to this question"
                className="p-2 rounded-full text-slate-500 hover:text-sky-600 hover:bg-sky-50 transition cursor-pointer shrink-0"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <textarea
                rows={1}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    handleSend()
                  }
                }}
                placeholder={MODES.find((m) => m.id === mode)?.promptHint}
                className="flex-1 bg-transparent text-sm text-slate-800 placeholder-slate-400 resize-none focus:outline-none py-1.5 max-h-36 leading-relaxed"
              />
              {streaming ? (
                <button
                  onClick={handleStop}
                  className="p-2 rounded-full bg-rose-100 text-rose-600 hover:bg-rose-200 border border-rose-200 transition cursor-pointer shrink-0"
                >
                  <StopCircle className="w-4 h-4" />
                </button>
              ) : (
                <button
                  disabled={!question.trim()}
                  onClick={() => handleSend()}
                  className="water-drop-primary p-2 rounded-full disabled:opacity-40 text-white cursor-pointer shrink-0"
                >
                  <Send className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
      </main>

      {showAddSource && (
        <AddSourceModal
          notebookId={activeNotebookId}
          defaultPlaylistMax={settings?.playlist_max_videos || 25}
          hasApiKey={!!settings?.has_api_key}
          onClose={() => setShowAddSource(false)}
          onAdded={(msg) => {
            refreshSources()
            showToast(msg)
          }}
          onOpenSettings={() => setShowSettings(true)}
        />
      )}

      {showSettings && (
        <SettingsModal
          notebookId={activeNotebookId}
          onClose={() => setShowSettings(false)}
          onSaved={(s) => {
            setSettings(s)
            setWebSearch(s.web_search ?? true)
            setStrictGrounding(s.strict_grounding ?? false)
            showToast('Settings saved')
          }}
        />
      )}

      <SourceInspector
        sourceId={inspectorSourceId}
        highlightChunkId={inspectorChunkId}
        activeCitation={inspectorCitation}
        onClose={() => {
          setInspectorSourceId(null)
          setInspectorChunkId(null)
          setInspectorCitation(null)
        }}
      />

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-2xl liquid-glass-strong text-xs font-semibold text-slate-800">
          {toast}
        </div>
      )}
    </div>
  )
}

function SourceRow({
  source,
  onToggle,
  onInspect,
  onDelete,
}: {
  source: SourceItem
  onToggle: () => void
  onInspect: () => void
  onDelete: () => void
}) {
  return (
    <div
      className={`group flex items-start gap-2 p-2 rounded-2xl border transition ${
        source.status === 'error'
          ? 'bg-rose-50/80 border-rose-200'
          : source.selected && source.status === 'ready'
          ? 'bg-white/70 border-white/95 shadow-xs hover:bg-white/90'
          : 'bg-white/25 border-transparent hover:bg-white/50 opacity-75'
      }`}
    >
      <button
        onClick={onToggle}
        disabled={source.status !== 'ready'}
        className="mt-0.5 text-slate-400 hover:text-sky-600 disabled:opacity-30 cursor-pointer shrink-0"
      >
        {source.status === 'processing' ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />
        ) : source.status === 'error' ? (
          <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
        ) : source.selected ? (
          <CheckSquare className="w-3.5 h-3.5 text-sky-600" />
        ) : (
          <Square className="w-3.5 h-3.5" />
        )}
      </button>

      <button onClick={onInspect} className="flex-1 min-w-0 text-left cursor-pointer">
        <div className="flex items-center gap-1.5">
          <SourceIcon type={source.source_type} className="w-3.5 h-3.5 shrink-0" />
          <span className="text-xs font-medium text-slate-800 truncate">{source.title}</span>
        </div>
        <div className="text-[10px] mt-0.5 truncate">
          {source.status === 'processing' ? (
            <span className="text-sky-600">{source.progress_msg || 'Processing…'}</span>
          ) : source.status === 'error' ? (
            <span className="text-rose-600" title={source.error_msg}>
              {source.error_msg || 'Failed to index'}
            </span>
          ) : (
            <span className="text-slate-500">
              {source.chunk_count} chunk{source.chunk_count === 1 ? '' : 's'}
              {source.has_embeddings ? ' · vector+fts' : ' · keyword'}
              {source.metadata?.ocr_used ? ' · AI OCR' : ''}
            </span>
          )}
        </div>
      </button>

      <button
        onClick={onDelete}
        title="Remove source"
        className="opacity-0 group-hover:opacity-100 p-1 rounded-full text-slate-400 hover:text-rose-500 transition cursor-pointer shrink-0"
      >
        <Trash2 className="w-3 h-3" />
      </button>
    </div>
  )
}
