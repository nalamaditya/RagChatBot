import { useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import {
  Activity,
  AlertCircle,
  BookOpen,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronRight,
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
  Mic,
  MicOff,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Plus,
  Scale,
  Send,
  Settings as SettingsIcon,
  ShieldCheck,
  Sparkles,
  Square,
  StopCircle,
  Sun,
  Trash2,
  X,
} from 'lucide-react'
import { api } from './api'
import { AddSourceModal } from './components/AddSourceModal'
import { ConfirmModal } from './components/ConfirmModal'
import { MarkdownMessage } from './components/MarkdownMessage'
import { RenameModal } from './components/RenameModal'
import { SettingsModal } from './components/SettingsModal'
import { SourceIcon, getSourceMeta } from './components/SourceIcon'
import { SourceInspector } from './components/SourceInspector'
import type { ChatMessage, ChatMode, ChatSession, Citation, Notebook, Settings, SourceItem } from './types'

type GroundingMode = 'hybrid_web' | 'hybrid' | 'sources_only'

const GROUNDING_MODES: { id: GroundingMode; label: string; desc: string; icon: any; color: string }[] = [
  { id: 'hybrid_web', label: 'Hybrid + Web', desc: 'Files first, then live web', icon: Globe, color: 't-primary' },
  { id: 'hybrid', label: 'Hybrid', desc: 'Files first, then AI knowledge', icon: Sparkles, color: 't-secondary' },
  { id: 'sources_only', label: 'Sources only', desc: 'Strictly from your files', icon: ShieldCheck, color: 'text-emerald-500' },
]

const MODES: { id: ChatMode; label: string; desc: string; icon: any; promptHint: string }[] = [
  { id: 'grounded', label: 'Ask', desc: 'Direct Q&A', icon: MessageSquare, promptHint: 'Ask anything based on your selected sources…' },
  { id: 'summary', label: 'Summary', desc: 'Structured overview', icon: BookOpen, promptHint: 'e.g., Summarize all selected sources in detail' },
  { id: 'takeaways', label: 'Takeaways', desc: 'Key insights & facts', icon: ListChecks, promptHint: 'e.g., Extract the top key takeaways & facts' },
  { id: 'quiz', label: 'Quiz', desc: 'Study guide & questions', icon: GraduationCap, promptHint: 'e.g., Quiz me on the most important concepts' },
  { id: 'compare', label: 'Compare', desc: 'Cross-source comparison', icon: Scale, promptHint: 'e.g., Compare what these sources say about…' },
]

export default function App() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [notebooks, setNotebooks] = useState<Notebook[]>([])
  const [activeNotebookId, setActiveNotebookId] = useState<string>('default')
  const [sources, setSources] = useState<SourceItem[]>([])
  const [chats, setChats] = useState<ChatSession[]>([])
  const [activeChatId, setActiveChatId] = useState<string>('')
  const [showChatMenu, setShowChatMenu] = useState(false)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [confirmState, setConfirmState] = useState<{
    title: string
    description: string
    confirmLabel?: string
    onConfirm: () => void
  } | null>(null)
  const [renameState, setRenameState] = useState<{
    title: string
    initialValue: string
    onSave: (newName: string) => void
  } | null>(null)
  const chatMenuRef = useRef<HTMLDivElement>(null)
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 768 : true,
  )
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    try {
      return localStorage.getItem('recallio-theme') === 'dark' ? 'dark' : 'light'
    } catch {
      return 'light'
    }
  })

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme)
    try {
      localStorage.setItem('recallio-theme', theme)
    } catch {}
  }, [theme])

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
  const [groundingMode, setGroundingMode] = useState<GroundingMode>('hybrid_web')
  const [openMenu, setOpenMenu] = useState<'task' | 'grounding' | null>(null)
  const [pendingImages, setPendingImages] = useState<File[]>([])
  const [streaming, setStreaming] = useState(false)
  const [streamText, setStreamText] = useState('')
  const [streamCitations, setStreamCitations] = useState<Citation[]>([])
  const abortRef = useRef<AbortController | null>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const bottomRef = useRef<HTMLDivElement>(null)
  const composerMenusRef = useRef<HTMLDivElement>(null)

  function handleToggleTheme(e: React.MouseEvent<HTMLButtonElement>) {
    const next: 'light' | 'dark' = theme === 'light' ? 'dark' : 'light'
    const btn = e.currentTarget
    const rect = btn.getBoundingClientRect()
    const x = rect.left + rect.width / 2
    const y = rect.top + rect.height / 2
    const endRadius = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y),
    )

    const doc = document as Document & {
      startViewTransition?: (cb: () => void) => { ready: Promise<void> }
    }
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    if (!doc.startViewTransition || reduced) {
      setTheme(next)
      return
    }

    const transition = doc.startViewTransition(() => {
      document.documentElement.setAttribute('data-theme', next)
      flushSync(() => setTheme(next))
    })

    transition.ready.then(() => {
      document.documentElement.animate(
        {
          clipPath: [
            `circle(0px at ${x}px ${y}px)`,
            `circle(${endRadius}px at ${x}px ${y}px)`,
          ],
        },
        {
          duration: 800,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
          pseudoElement: '::view-transition-new(root)',
        },
      )
    })
  }

  // Derived flags for API calls
  const strictGrounding = groundingMode === 'sources_only'
  const webSearch = groundingMode === 'hybrid_web'

  // Close dropdowns on outside click
  useEffect(() => {
    if (!openMenu) return
    const onDocClick = (e: MouseEvent) => {
      if (composerMenusRef.current && !composerMenusRef.current.contains(e.target as Node)) {
        setOpenMenu(null)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [openMenu])

  // Toast
  const [toast, setToast] = useState<string | null>(null)
  const showToast = (msg: string) => {
    setToast(msg)
    setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 3500)
  }

  // Voice-to-text (Web Speech API)
  const [listening, setListening] = useState(false)
  const recognitionRef = useRef<any>(null)
  const voicePrefixRef = useRef('')

  const stopVoiceInput = () => {
    try {
      recognitionRef.current?.stop()
    } catch {
      // ignore
    }
    recognitionRef.current = null
    setListening(false)
  }

  const toggleVoiceInput = () => {
    if (listening) {
      stopVoiceInput()
      return
    }
    const SpeechRec = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition
    if (!SpeechRec) {
      showToast('Voice input is not supported in this browser — try Chrome or Edge.')
      return
    }
    const rec = new SpeechRec()
    rec.continuous = true
    rec.interimResults = true
    rec.lang = navigator.language || 'en-US'
    voicePrefixRef.current = question.trim() ? question.trimEnd() + ' ' : ''

    rec.onresult = (event: any) => {
      let transcript = ''
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript
      }
      setQuestion(voicePrefixRef.current + transcript)
    }
    rec.onerror = (event: any) => {
      if (event?.error && event.error !== 'aborted' && event.error !== 'no-speech') {
        showToast(`Mic error: ${event.error}`)
      }
      setListening(false)
      recognitionRef.current = null
    }
    rec.onend = () => {
      setListening(false)
      recognitionRef.current = null
    }

    recognitionRef.current = rec
    setListening(true)
    try {
      rec.start()
    } catch {
      setListening(false)
      recognitionRef.current = null
      showToast('Could not start microphone.')
    }
  }

  useEffect(() => () => stopVoiceInput(), [])

  useEffect(() => {
    api.getSettings().then((s) => {
      setSettings(s)
      setGroundingMode(s.strict_grounding ? 'sources_only' : s.web_search === false ? 'hybrid' : 'hybrid_web')
    }).catch(() => {})
    api.listNotebooks().then((res) => {
      setNotebooks(res.notebooks)
      if (res.notebooks.length && !res.notebooks.some((n) => n.id === activeNotebookId)) {
        setActiveNotebookId(res.notebooks[0].id)
      }
    }).catch(() => {})
  }, [])

  // Close chat menu on outside click
  useEffect(() => {
    if (!showChatMenu) return
    const onDocClick = (e: MouseEvent) => {
      if (chatMenuRef.current && !chatMenuRef.current.contains(e.target as Node)) {
        setShowChatMenu(false)
      }
    }
    document.addEventListener('mousedown', onDocClick)
    return () => document.removeEventListener('mousedown', onDocClick)
  }, [showChatMenu])

  useEffect(() => {
    if (!activeNotebookId) return
    api.listSources(activeNotebookId).then((r) => setSources(r.sources)).catch(() => {})
    api.listChats(activeNotebookId).then((r) => {
      setChats(r.chats)
      if (r.chats.length) {
        setActiveChatId(r.chats[0].id)
      } else {
        setActiveChatId('')
        setMessages([])
      }
    }).catch(() => {})
  }, [activeNotebookId])

  // Load messages when active chat changes
  useEffect(() => {
    if (!activeChatId) return
    api.listChatMessages(activeChatId).then((r) => setMessages(r.messages)).catch(() => {})
  }, [activeChatId])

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
  const activeChat = chats.find((c) => c.id === activeChatId)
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

  function handleRenameSource(src: SourceItem) {
    setRenameState({
      title: 'Rename Source',
      initialValue: src.title,
      onSave: async (newName) => {
        setRenameState(null)
        await api.renameSource(src.id, newName)
        setSources((prev) => prev.map((x) => (x.id === src.id ? { ...x, title: newName } : x)))
        showToast('Source renamed')
      },
    })
  }

  function handleDeleteSource(id: string) {
    const src = sources.find((s) => s.id === id)
    setConfirmState({
      title: 'Delete source?',
      description: `Remove "${src?.title || 'this source'}" and all its indexed chunks from this notebook? This cannot be undone.`,
      confirmLabel: 'Delete Source',
      onConfirm: async () => {
        setConfirmState(null)
        await api.deleteSource(id)
        if (inspectorSourceId === id) setInspectorSourceId(null)
        await refreshSources()
        showToast('Source removed')
      },
    })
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

  function handleRenameNotebook(nb: Notebook) {
    setShowNbMenu(false)
    setRenameState({
      title: 'Rename Notebook',
      initialValue: nb.name,
      onSave: async (newName) => {
        setRenameState(null)
        await api.updateNotebook(nb.id, newName)
        setNotebooks((prev) => prev.map((x) => (x.id === nb.id ? { ...x, name: newName } : x)))
        showToast('Notebook renamed')
      },
    })
  }

  function handleRenameChat(ch: ChatSession) {
    setShowChatMenu(false)
    setRenameState({
      title: 'Rename Chat',
      initialValue: ch.title,
      onSave: async (newName) => {
        setRenameState(null)
        await api.renameChat(ch.id, newName)
        setChats((prev) => prev.map((x) => (x.id === ch.id ? { ...x, title: newName } : x)))
        showToast('Chat renamed')
      },
    })
  }

  function handleDeleteNotebook(id: string) {
    if (notebooks.length <= 1) {
      showToast('Keep at least one notebook')
      return
    }
    const nb = notebooks.find((n) => n.id === id)
    setConfirmState({
      title: 'Delete notebook?',
      description: `Permanently delete "${nb?.name || 'this notebook'}" along with all its sources, chats, and messages?`,
      confirmLabel: 'Delete Notebook',
      onConfirm: async () => {
        setConfirmState(null)
        await api.deleteNotebook(id)
        const remaining = notebooks.filter((n) => n.id !== id)
        setNotebooks(remaining)
        if (activeNotebookId === id && remaining.length) {
          setActiveNotebookId(remaining[0].id)
        }
        showToast('Notebook deleted')
      },
    })
  }

  async function handleCreateChat() {
    const res = await api.createChat(activeNotebookId, 'New Chat')
    setChats((prev) => [res.chat, ...prev])
    setActiveChatId(res.chat.id)
    setMessages([])
    setShowChatMenu(false)
    showToast('Started new chat')
  }

  function handleDeleteChat(chatId: string) {
    const target = chats.find((c) => c.id === chatId)
    setConfirmState({
      title: 'Delete chat?',
      description: `Permanently delete "${target?.title || 'this chat'}" and all messages inside it? Your notebook sources will stay safe.`,
      confirmLabel: 'Delete Chat',
      onConfirm: async () => {
        setConfirmState(null)
        await api.deleteChat(chatId)
        const res = await api.listChats(activeNotebookId)
        setChats(res.chats)
        if (activeChatId === chatId && res.chats.length) {
          setActiveChatId(res.chats[0].id)
        }
        showToast('Chat deleted')
      },
    })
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
          chatId: activeChatId || undefined,
          question: q,
          mode: useMode,
          strictGrounding,
          webSearch: strictGrounding ? false : webSearch,
          images: imgs,
        },
        {
          onUserMessage: (msg) => {
            setMessages((prev) => [...prev, msg])
            if (msg.chat_id && msg.chat_id !== activeChatId) setActiveChatId(msg.chat_id)
            api.listChats(activeNotebookId).then((r) => setChats(r.chats)).catch(() => {})
          },
          onCitations: (cits) => setStreamCitations(cits),
          onToken: (tok) => setStreamText((prev) => prev + tok),
          onDone: (msg) => {
            setMessages((prev) => [...prev, msg])
            setStreamText('')
            setStreamCitations([])
            api.listChats(activeNotebookId).then((r) => setChats(r.chats)).catch(() => {})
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

  function handleClearChat() {
    if (!activeChatId) return
    setConfirmState({
      title: 'Clear messages?',
      description: `Clear all messages in "${activeChat?.title || 'this chat'}"? Your sources and other chats will stay intact.`,
      confirmLabel: 'Clear Chat',
      onConfirm: async () => {
        setConfirmState(null)
        await api.clearChatMessages(activeChatId)
        setMessages([])
        api.listChats(activeNotebookId).then((r) => setChats(r.chats)).catch(() => {})
        showToast('Chat cleared')
      },
    })
  }

  const starterPrompts = [
    { label: 'Summarize everything', mode: 'summary' as ChatMode, prompt: 'Give me a comprehensive summary of all selected sources with key citations.' },
    { label: 'Top key takeaways', mode: 'takeaways' as ChatMode, prompt: 'What are the most important takeaways, facts, and insights across these sources?' },
    { label: 'Generate practice quiz', mode: 'quiz' as ChatMode, prompt: 'Create a study guide and practice quiz with an answer key based strictly on these sources.' },
    { label: 'Compare all sources', mode: 'compare' as ChatMode, prompt: 'Compare what the different sources say, including agreements, differences, and gaps.' },
  ]

  return (
    <div className="h-[100dvh] w-screen flex liquid-canvas t-primary overflow-hidden p-0 md:p-3 gap-0 md:gap-3 relative">
      {/* Mobile Sidebar Backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-[2px] z-30 md:hidden"
          onClick={() => setSidebarOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar (slide-over drawer on mobile, side panel on desktop) */}
      <aside
        className={`${
          sidebarOpen
            ? 'translate-x-0 w-[85vw] max-w-80 md:w-80 opacity-100'
            : '-translate-x-full md:translate-x-0 w-0 opacity-0 pointer-events-none'
        } fixed inset-y-0 left-0 z-40 md:relative md:inset-auto md:z-10 shrink-0 transition-all duration-200 overflow-hidden liquid-glass rounded-none md:rounded-2xl flex flex-col`}
      >
        <div className="w-[85vw] max-w-80 md:w-80 flex flex-col h-full">
          {/* Brand + Notebook Switcher */}
          <div className="p-4 border-b b-subtle">
            <div className="flex items-center justify-between mb-3.5">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl flex items-center justify-center shrink-0">
                  <img
                    src={theme === 'dark' ? '/recallio-logo-dark.svg' : '/recallio-logo-light.svg'}
                    alt="Recallio"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div>
                  <div className="text-sm font-bold tracking-tight t-primary leading-none">Recallio</div>
                  <div className="text-[10.5px] t-muted mt-0.5">Minimal Multimodal RAG</div>
                </div>
              </div>
              <button
                onClick={() => setSidebarOpen(false)}
                title="Collapse sidebar"
                className="p-1.5 rounded-lg t-muted hover:bg-[var(--bg-soft)] transition cursor-pointer"
              >
                <PanelLeftClose className="w-4 h-4" />
              </button>
            </div>

            {/* Notebook dropdown */}
            <div className="relative">
              <button
                onClick={() => setShowNbMenu((v) => !v)}
                className="w-full flex items-center justify-between px-3 py-2 rounded-xl water-drop text-xs cursor-pointer"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <BookOpen className="w-3.5 h-3.5 t-primary shrink-0" />
                  <span className="font-semibold t-primary truncate">{activeNotebook?.name || 'Notebook'}</span>
                </div>
                <ChevronDown className="w-3.5 h-3.5 t-muted shrink-0" />
              </button>

              {showNbMenu && (
                <div className="absolute left-0 right-0 mt-1.5 z-30 liquid-glass-strong rounded-xl p-1.5 space-y-1">
                  <div className="max-h-48 overflow-y-auto space-y-0.5">
                    {notebooks.map((nb) => (
                      <div
                        key={nb.id}
                        className={`flex items-center justify-between px-2.5 py-2 rounded-lg text-xs cursor-pointer group transition ${
                          nb.id === activeNotebookId ? 'menu-item-active' : 'menu-item-idle'
                        }`}
                        onClick={() => {
                          setActiveNotebookId(nb.id)
                          setShowNbMenu(false)
                        }}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-semibold">{nb.name}</div>
                          <div className="text-[10px] t-muted">
                            {nb.source_count} sources · {nb.total_chunks} chunks
                          </div>
                        </div>
                        <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 shrink-0">
                          <button
                            onClick={(e) => {
                              e.stopPropagation()
                              handleRenameNotebook(nb)
                            }}
                            title="Rename notebook"
                            className="p-1 t-muted hover:text-[var(--text-primary)] cursor-pointer"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                          {notebooks.length > 1 && (
                            <button
                              onClick={(e) => {
                                e.stopPropagation()
                                handleDeleteNotebook(nb.id)
                              }}
                              title="Delete notebook"
                              className="p-1 t-muted hover:text-red-500 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="border-t b-subtle pt-1.5">
                    {creatingNb ? (
                      <div className="flex gap-1">
                        <input
                          autoFocus
                          value={newNbName}
                          onChange={(e) => setNewNbName(e.target.value)}
                          onKeyDown={(e) => e.key === 'Enter' && handleCreateNotebook()}
                          placeholder="Notebook name…"
                          className="surface-input flex-1 px-2.5 py-1.5 rounded-lg text-xs"
                        />
                        <button
                          onClick={handleCreateNotebook}
                          className="px-2.5 py-1.5 rounded-lg water-drop-primary text-xs font-semibold cursor-pointer"
                        >
                          <Check className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setCreatingNb(true)}
                        className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium t-primary hover:bg-[var(--bg-soft)] transition cursor-pointer"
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
          <div className="p-3.5 border-b b-subtle space-y-2">
            <button
              onClick={() => setShowAddSource(true)}
              className="w-full py-2.5 px-3 rounded-xl water-drop-primary text-xs font-semibold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Plus className="w-4 h-4" /> Add Source
            </button>

            {sources.length > 0 && (
              <div className="flex items-center justify-between text-[11px] t-muted px-1">
                <span>
                  {selectedReadySources.length}/{readySources.length} active for RAG
                </span>
                <div className="flex gap-2">
                  <button onClick={() => handleToggleAll(true)} className="hover:text-[var(--text-primary)] font-medium cursor-pointer">
                    All
                  </button>
                  <button onClick={() => handleToggleAll(false)} className="hover:text-[var(--text-primary)] font-medium cursor-pointer">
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
                <div className="w-11 h-11 rounded-xl water-drop flex items-center justify-center mx-auto mb-3 t-primary">
                  <BookOpen className="w-5 h-5" />
                </div>
                <div className="text-xs font-semibold t-primary">No sources yet</div>
                <p className="text-[11px] t-muted mt-1 leading-relaxed">
                  Add any YouTube video, playlist, web link, PDF, document, spreadsheet, image, or text note.
                </p>
              </div>
            ) : (
              <>
                {groupedSources.groups.map((grp) => {
                  const collapsed = !!collapsedGroups[grp.groupId]
                  const readyCount = grp.items.filter((i) => i.status === 'ready').length
                  return (
                    <div key={grp.groupId} className="rounded-xl border b-subtle bg-soft overflow-hidden">
                      <button
                        onClick={() => setCollapsedGroups((p) => ({ ...p, [grp.groupId]: !collapsed }))}
                        className="w-full px-2.5 py-2 flex items-center gap-2 hover:bg-[var(--bg-soft-hover)] text-left transition cursor-pointer"
                      >
                        {collapsed ? (
                          <ChevronRight className="w-3.5 h-3.5 t-muted shrink-0" />
                        ) : (
                          <ChevronDown className="w-3.5 h-3.5 t-muted shrink-0" />
                        )}
                        <ListVideo className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold t-primary truncate">{grp.groupTitle}</div>
                          <div className="text-[10px] t-muted">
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
                              onRename={() => handleRenameSource(src)}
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
                    onRename={() => handleRenameSource(src)}
                    onDelete={() => handleDeleteSource(src.id)}
                  />
                ))}
              </>
            )}
          </div>
        </div>
      </aside>

      {/* Main Chat Panel */}
      <main className="flex-1 flex flex-col min-w-0 h-full liquid-glass rounded-none md:rounded-2xl overflow-hidden relative z-10">
        {/* Top Bar */}
        <header className="h-14 shrink-0 px-3 md:px-5 border-b b-subtle bg-panel flex items-center justify-between gap-2 md:gap-3">
          <div className="flex items-center gap-2 md:gap-2.5 min-w-0">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                title="Open sidebar"
                aria-label="Open sidebar"
                className="p-1.5 rounded-lg t-muted hover:bg-[var(--bg-soft)] transition cursor-pointer shrink-0"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}

            {/* Chat Thread Switcher Dropdown */}
            <div ref={chatMenuRef} className="relative min-w-0">
              <button
                type="button"
                onClick={() => setShowChatMenu((v) => !v)}
                className="water-drop inline-flex items-center gap-1.5 px-2.5 md:px-3 py-1.5 rounded-xl text-xs font-semibold max-w-[165px] sm:max-w-[230px] cursor-pointer"
              >
                <MessageSquare className="w-3.5 h-3.5 t-primary shrink-0" />
                <span className="truncate">{activeChat?.title || 'New Chat'}</span>
                <span className="text-[10px] t-muted font-normal shrink-0">({chats.length})</span>
                <ChevronDown className={`w-3 h-3 t-muted shrink-0 transition-transform ${showChatMenu ? 'rotate-180' : ''}`} />
              </button>

              {showChatMenu && (
                <div className="absolute left-0 top-full mt-1.5 w-72 liquid-glass-strong rounded-xl p-1.5 z-40 space-y-1">
                  <button
                    type="button"
                    onClick={handleCreateChat}
                    className="w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs font-semibold water-drop-primary cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Chat
                  </button>
                  <div className="px-2 pt-1.5 pb-0.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
                    Chats in {activeNotebook?.name || 'Notebook'}
                  </div>
                  <div className="max-h-60 overflow-y-auto space-y-0.5">
                    {chats.map((ch) => {
                      const active = ch.id === activeChatId
                      return (
                        <div
                          key={ch.id}
                          onClick={() => {
                            setActiveChatId(ch.id)
                            setShowChatMenu(false)
                          }}
                          className={`group flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-xs cursor-pointer transition ${
                            active ? 'menu-item-active' : 'menu-item-idle'
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate font-semibold">{ch.title}</div>
                            <div className="text-[10px] t-muted">
                              {ch.message_count} message{ch.message_count === 1 ? '' : 's'}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 shrink-0">
                            <button
                              type="button"
                              title="Rename chat"
                              onClick={(e) => {
                                e.stopPropagation()
                                handleRenameChat(ch)
                              }}
                              className="p-1 rounded-lg water-drop cursor-pointer"
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              title="Delete chat"
                              onClick={(e) => {
                                e.stopPropagation()
                                setShowChatMenu(false)
                                handleDeleteChat(ch.id)
                              }}
                              className="p-1 rounded-lg danger-icon-btn cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={handleCreateChat}
              title="Start a new chat in this notebook"
              className="water-drop p-1.5 rounded-lg cursor-pointer shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>

            {groundingMode === 'sources_only' ? (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10.5px] font-medium badge-green">
                <ShieldCheck className="w-3 h-3" /> Sources only
              </span>
            ) : groundingMode === 'hybrid' ? (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10.5px] font-medium badge-neutral">
                <Sparkles className="w-3 h-3" /> Hybrid
              </span>
            ) : (
              <span className="hidden md:inline-flex items-center gap-1 px-2.5 py-0.5 rounded-lg text-[10.5px] font-medium badge-amber">
                <Globe className="w-3 h-3" /> Hybrid + Web
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowSettings(true)}
              className="water-drop inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11px] font-semibold cursor-pointer"
            >
              <KeyRound className="w-3 h-3" />
              {settings?.has_api_key ? settings.chat_model : 'Add Gemini Key'}
            </button>

            <button
              onClick={handleToggleTheme}
              title={theme === 'light' ? 'Switch to dark theme' : 'Switch to light theme'}
              className="water-drop p-2 rounded-xl cursor-pointer transition-transform active:scale-90"
            >
              {theme === 'light' ? <Moon className="w-4 h-4" /> : <Sun className="w-4 h-4 text-[#FFD84D]" />}
            </button>

            {messages.length > 0 && (
              <button
                onClick={handleClearChat}
                title="Clear conversation"
                className="danger-icon-btn p-2 rounded-xl transition cursor-pointer"
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}

            <button
              onClick={() => setShowSettings(true)}
              title="Settings"
              className="water-drop-primary p-2 rounded-xl cursor-pointer"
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
                <div className="w-16 h-16 rounded-2xl flex items-center justify-center mx-auto">
                  <img
                    src={theme === 'dark' ? '/recallio-logo-dark.svg' : '/recallio-logo-light.svg'}
                    alt="Recallio"
                    className="w-full h-full object-contain"
                  />
                </div>
                <div className="space-y-2 max-w-lg mx-auto">
                  <h2 className="text-2xl font-semibold t-primary tracking-tight">Ask anything from your sources</h2>
                  <p className="text-sm t-muted leading-relaxed">
                    Drop YouTube videos, full playlists, web links, PDFs, Word docs, PowerPoints, spreadsheets, images, or plain text — and get accurate, cited answers.
                  </p>
                </div>

                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] t-secondary">
                  {['YouTube Videos', 'Full Playlists', 'Web Links', 'PDF & OCR', 'DOCX / PPTX / XLSX', 'Images (Vision)', 'Plain Text'].map(
                    (badge) => (
                      <span key={badge} className="water-drop px-3 py-1 rounded-lg font-medium">
                        {badge}
                      </span>
                    ),
                  )}
                </div>

                {readySources.length === 0 ? (
                  <button
                    onClick={() => setShowAddSource(true)}
                    className="water-drop-primary inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold cursor-pointer"
                  >
                    <Plus className="w-4 h-4" /> Add Your First Source
                  </button>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-left max-w-xl mx-auto pt-2">
                    {starterPrompts.map((sp) => (
                      <button
                        key={sp.label}
                        onClick={() => handleSend(sp.prompt, sp.mode)}
                        className="water-drop p-3.5 rounded-xl text-left cursor-pointer group"
                      >
                        <div className="text-xs font-semibold t-primary">{sp.label}</div>
                        <div className="text-[11px] t-muted mt-1 line-clamp-2">{sp.prompt}</div>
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
                                className="w-28 h-28 object-cover rounded-xl border b-subtle"
                              />
                            ))}
                          </div>
                        )}
                        <div className="px-4 py-2.5 rounded-2xl rounded-tr-sm user-bubble text-sm whitespace-pre-wrap leading-relaxed">
                          {msg.content}
                        </div>
                      </div>
                    ) : (
                      <div className="w-full space-y-3">
                        <div className="flex items-start gap-3">
                          <div className="w-7 h-7 rounded-lg bg-[#FFD84D] flex items-center justify-center shrink-0 mt-0.5">
                            <Sparkles className="w-3.5 h-3.5 text-[#18181B]" />
                          </div>
                          <div className="flex-1 min-w-0 assistant-bubble rounded-2xl rounded-tl-sm px-4 py-3.5">
                            <MarkdownMessage
                              content={msg.content}
                              citations={msg.citations || []}
                              onCitationClick={openCitation}
                            />

                            {msg.citations && msg.citations.length > 0 && (
                              <div className="mt-4 pt-3 border-t b-subtle">
                                <button
                                  onClick={() =>
                                    setExpandedCitations((p) => ({ ...p, [msg.id]: !p[msg.id] }))
                                  }
                                  className="inline-flex items-center gap-1.5 text-[11px] font-medium t-muted hover:text-[var(--text-primary)] transition cursor-pointer"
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
                                          className="water-drop p-2.5 rounded-xl text-left cursor-pointer"
                                        >
                                          <div className="flex items-center justify-between gap-1.5 mb-1">
                                            <div className="flex items-center gap-1.5 min-w-0">
                                              <span className="cite-pill inline-flex items-center justify-center w-4 h-4 rounded text-[10px] font-bold shrink-0">
                                                {c.number}
                                              </span>
                                              <SourceIcon type={c.source_type} className="w-3 h-3 shrink-0" />
                                              <span className="text-[11px] font-semibold t-primary truncate">
                                                {c.source_title}
                                              </span>
                                            </div>
                                            {c.url && c.url.startsWith('http') && (
                                              <ExternalLink className="w-3 h-3 t-faint shrink-0" />
                                            )}
                                          </div>
                                          <div className="flex items-center gap-1.5 text-[10px] t-muted mb-1">
                                            <span className={sm.color}>{sm.label}</span>
                                            {c.metadata?.timestamp_label && <span>· @{c.metadata.timestamp_label}</span>}
                                            {c.metadata?.page && <span>· Page {c.metadata.page}</span>}
                                            {c.metadata?.slide && <span>· Slide {c.metadata.slide}</span>}
                                            {c.methods?.length > 0 && (
                                              <span className="ml-auto t-faint">{c.methods.join(' + ')}</span>
                                            )}
                                          </div>
                                          <div className="text-[11px] t-secondary line-clamp-2">{c.excerpt}</div>
                                        </button>
                                      )
                                    })}
                                  </div>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* Compact separate RAG Evaluation Box */}
                        {(settings?.show_evaluation ?? true) && msg.evaluation && (
                          <div className="ml-10">
                            <EvaluationBox evaluation={msg.evaluation} />
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                ))}

                {streaming && (
                  <div className="flex items-start gap-3">
                    <div className="w-7 h-7 rounded-lg bg-[#FFD84D] flex items-center justify-center shrink-0 mt-0.5">
                      <Sparkles className="w-3.5 h-3.5 text-[#18181B] animate-pulse" />
                    </div>
                    <div className="flex-1 min-w-0 assistant-bubble rounded-2xl rounded-tl-sm px-4 py-3.5">
                      {streamText ? (
                        <MarkdownMessage
                          content={streamText}
                          citations={streamCitations}
                          onCitationClick={openCitation}
                        />
                      ) : (
                        <div className="flex items-center gap-2 text-xs t-muted animate-pulse-soft">
                          <Loader2 className="w-3.5 h-3.5 animate-spin t-primary" />
                          Searching {selectedReadySources.length} source{selectedReadySources.length === 1 ? '' : 's'} & generating answer…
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
        <div className="shrink-0 px-4 pb-4 pt-3 border-t b-subtle bg-panel">
          <div className="max-w-3xl mx-auto space-y-2">
            {/* Task Mode & Grounding Mode Dropdowns */}
            <div ref={composerMenusRef} className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {/* Task Mode Dropdown */}
                <div className="relative">
                  {(() => {
                    const activeTask = MODES.find((m) => m.id === mode) || MODES[0]
                    const TaskIcon = activeTask.icon
                    return (
                      <button
                        type="button"
                        onClick={() => setOpenMenu((cur) => (cur === 'task' ? null : 'task'))}
                        className="water-drop inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11.5px] font-semibold cursor-pointer"
                      >
                        <TaskIcon className="w-3.5 h-3.5 t-primary" />
                        <span>{activeTask.label}</span>
                        <ChevronDown className={`w-3 h-3 t-muted transition-transform ${openMenu === 'task' ? 'rotate-180' : ''}`} />
                      </button>
                    )
                  })()}

                  {openMenu === 'task' && (
                    <div className="absolute bottom-full left-0 mb-2 w-56 liquid-glass-strong rounded-xl p-1.5 z-30 space-y-0.5">
                      <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
                        Task Mode
                      </div>
                      {MODES.map((m) => {
                        const Icon = m.icon
                        const active = mode === m.id
                        return (
                          <button
                            key={m.id}
                            type="button"
                            onClick={() => {
                              setMode(m.id)
                              setOpenMenu(null)
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition cursor-pointer ${
                              active ? 'menu-item-active' : 'menu-item-idle'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Icon className={`w-3.5 h-3.5 shrink-0 ${active ? 't-primary' : 't-muted'}`} />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold leading-tight">{m.label}</div>
                                <div className="text-[10px] t-muted truncate">{m.desc}</div>
                              </div>
                            </div>
                            {active && <Check className="w-3.5 h-3.5 t-primary shrink-0" />}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>

                {/* Grounding Mode Dropdown */}
                <div className="relative">
                  {(() => {
                    const activeG = GROUNDING_MODES.find((g) => g.id === groundingMode) || GROUNDING_MODES[0]
                    const GIcon = activeG.icon
                    return (
                      <button
                        type="button"
                        onClick={() => setOpenMenu((cur) => (cur === 'grounding' ? null : 'grounding'))}
                        className="water-drop inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-[11.5px] font-semibold cursor-pointer"
                      >
                        <GIcon className={`w-3.5 h-3.5 ${activeG.color}`} />
                        <span>{activeG.label}</span>
                        <ChevronDown className={`w-3 h-3 t-muted transition-transform ${openMenu === 'grounding' ? 'rotate-180' : ''}`} />
                      </button>
                    )
                  })()}

                  {openMenu === 'grounding' && (
                    <div className="absolute bottom-full left-0 mb-2 w-60 liquid-glass-strong rounded-xl p-1.5 z-30 space-y-0.5">
                      <div className="px-2.5 pt-1 pb-0.5 text-[10px] font-semibold uppercase tracking-wider t-faint">
                        Answer Source
                      </div>
                      {GROUNDING_MODES.map((g) => {
                        const Icon = g.icon
                        const active = groundingMode === g.id
                        return (
                          <button
                            key={g.id}
                            type="button"
                            onClick={() => {
                              setGroundingMode(g.id)
                              setOpenMenu(null)
                            }}
                            className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-left transition cursor-pointer ${
                              active ? 'menu-item-active' : 'menu-item-idle'
                            }`}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <Icon className={`w-3.5 h-3.5 shrink-0 ${g.color}`} />
                              <div className="min-w-0">
                                <div className="text-xs font-semibold leading-tight">{g.label}</div>
                                <div className="text-[10px] t-muted truncate">{g.desc}</div>
                              </div>
                            </div>
                            {active && <Check className="w-3.5 h-3.5 t-primary shrink-0" />}
                          </button>
                        )
                      })}
                    </div>
                  )}
                </div>
              </div>

              <span className="text-[11px] t-muted shrink-0 hidden sm:inline">
                {selectedReadySources.length} source{selectedReadySources.length === 1 ? '' : 's'} active
              </span>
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
            <div className="surface-composer flex items-end gap-2 p-2 rounded-2xl transition">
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
                className="p-2 rounded-xl t-muted hover:text-[var(--text-primary)] hover:bg-[var(--bg-soft-hover)] transition cursor-pointer shrink-0"
              >
                <ImagePlus className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={toggleVoiceInput}
                title={listening ? 'Stop voice input' : 'Speak your prompt (Mic)'}
                aria-label={listening ? 'Stop voice input' : 'Speak your prompt'}
                className={`p-2 rounded-xl transition cursor-pointer shrink-0 ${
                  listening
                    ? 'bg-red-50 text-red-600 border border-red-200 animate-pulse'
                    : 't-muted hover:text-[var(--text-primary)] hover:bg-[var(--bg-soft-hover)]'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>
              <textarea
                rows={1}
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault()
                    if (listening) stopVoiceInput()
                    handleSend()
                  }
                }}
                placeholder={listening ? 'Listening… speak your prompt' : MODES.find((m) => m.id === mode)?.promptHint}
                className="flex-1 bg-transparent text-sm t-primary placeholder-[var(--text-faint)] resize-none focus:outline-none py-1.5 max-h-36 leading-relaxed"
              />
              {streaming ? (
                <button
                  onClick={handleStop}
                  className="p-2 rounded-xl bg-red-50 text-red-600 hover:bg-red-100 border border-red-200 transition cursor-pointer shrink-0"
                >
                  <StopCircle className="w-4 h-4" />
                </button>
              ) : (
                <button
                  disabled={!question.trim()}
                  onClick={() => {
                    if (listening) stopVoiceInput()
                    handleSend()
                  }}
                  className="water-drop-primary p-2 rounded-xl disabled:opacity-40 cursor-pointer shrink-0"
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
            setGroundingMode(s.strict_grounding ? 'sources_only' : s.web_search === false ? 'hybrid' : 'hybrid_web')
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

      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          description={confirmState.description}
          confirmLabel={confirmState.confirmLabel}
          onConfirm={confirmState.onConfirm}
          onCancel={() => setConfirmState(null)}
        />
      )}

      {renameState && (
        <RenameModal
          title={renameState.title}
          initialValue={renameState.initialValue}
          onSave={renameState.onSave}
          onCancel={() => setRenameState(null)}
        />
      )}

      {toast && (
        <div className="fixed bottom-5 right-5 z-50 px-4 py-2.5 rounded-xl liquid-glass-strong text-xs font-semibold t-primary">
          {toast}
        </div>
      )}
    </div>
  )
}

function EvaluationBox({ evaluation }: { evaluation: NonNullable<ChatMessage['evaluation']> }) {
  const metrics = [
    { label: 'Retrieval', value: evaluation.retrieval_quality },
    { label: 'Context', value: evaluation.context },
    { label: 'Accuracy', value: evaluation.answer_accuracy },
    { label: 'Faithfulness', value: evaluation.faithfulness },
  ]
  const barColor = (v: number) =>
    v >= 75 ? '#16A34A' : v >= 50 ? '#EAB308' : '#EF4444'

  return (
    <div className="inline-flex flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 rounded-xl bg-panel border b-subtle text-[10.5px]">
      <span className="inline-flex items-center gap-1 font-semibold t-muted uppercase tracking-wider text-[9.5px]">
        <Activity className="w-3 h-3 t-primary" /> Eval
      </span>
      {metrics.map((m) => (
        <div key={m.label} className="flex items-center gap-1.5">
          <span className="t-muted">{m.label}</span>
          <div className="w-10 h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--bg-soft-hover)' }}>
            <div
              className="h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.max(4, Math.min(100, m.value))}%`, background: barColor(m.value) }}
            />
          </div>
          <span className="font-semibold t-primary tabular-nums">{m.value}%</span>
        </div>
      ))}
      <span className="pl-2 border-l b-subtle font-semibold t-primary tabular-nums">
        Avg {evaluation.overall}%
      </span>
    </div>
  )
}

function SourceRow({
  source,
  onToggle,
  onInspect,
  onRename,
  onDelete,
}: {
  source: SourceItem
  onToggle: () => void
  onInspect: () => void
  onRename: () => void
  onDelete: () => void
}) {
  return (
    <div
      className={`group flex items-start gap-2 p-2.5 rounded-xl border transition ${
        source.status === 'error'
          ? 'source-card-error'
          : source.selected && source.status === 'ready'
          ? 'source-card-active'
          : 'source-card-idle'
      }`}
    >
      <button
        onClick={onToggle}
        disabled={source.status !== 'ready'}
        className="mt-0.5 t-faint hover:text-[var(--text-primary)] disabled:opacity-30 cursor-pointer shrink-0"
      >
        {source.status === 'processing' ? (
          <Loader2 className="w-3.5 h-3.5 animate-spin t-primary" />
        ) : source.status === 'error' ? (
          <AlertCircle className="w-3.5 h-3.5 text-red-500" />
        ) : source.selected ? (
          <CheckSquare className="w-3.5 h-3.5 t-primary" />
        ) : (
          <Square className="w-3.5 h-3.5" />
        )}
      </button>

      <button onClick={onInspect} className="flex-1 min-w-0 text-left cursor-pointer">
        <div className="flex items-center gap-1.5">
          <SourceIcon type={source.source_type} className="w-3.5 h-3.5 shrink-0" />
          <span className="text-xs font-medium t-primary truncate">{source.title}</span>
        </div>
        <div className="text-[10px] mt-0.5 truncate">
          {source.status === 'processing' ? (
            <span className="t-secondary">{source.progress_msg || 'Processing…'}</span>
          ) : source.status === 'error' ? (
            <span className="text-red-500" title={source.error_msg}>
              {source.error_msg || 'Failed to index'}
            </span>
          ) : (
            <span className="t-muted">
              {source.chunk_count} chunk{source.chunk_count === 1 ? '' : 's'}
              {source.has_embeddings ? ' · vector+fts' : ' · keyword'}
              {source.metadata?.ocr_used ? ' · AI OCR' : ''}
            </span>
          )}
        </div>
      </button>

      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition shrink-0">
        <button
          onClick={onRename}
          title="Rename source"
          className="water-drop p-1 rounded-lg cursor-pointer"
        >
          <Pencil className="w-3 h-3" />
        </button>
        <button
          onClick={onDelete}
          title="Remove source"
          className="danger-icon-btn p-1 rounded-lg transition cursor-pointer"
        >
          <Trash2 className="w-3 h-3" />
        </button>
      </div>
    </div>
  )
}
