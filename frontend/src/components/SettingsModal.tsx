import { useEffect, useState } from 'react'
import {
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  ShieldCheck,
  X,
  XCircle,
} from 'lucide-react'
import { api } from '../api'
import type { Settings, TestResult } from '../types'

interface Props {
  notebookId: string
  onClose: () => void
  onSaved: (settings: Settings) => void
}

const DEFAULT_MODELS = [
  'gemini-flash-latest',
  'gemini-3.8-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-pro',
]

export function SettingsModal({ notebookId, onClose, onSaved }: Props) {
  const [form, setForm] = useState<Settings | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [models, setModels] = useState<string[]>(DEFAULT_MODELS)
  const [embModels, setEmbModels] = useState<string[]>(['gemini-embedding-001', 'gemini-embedding-2-preview'])
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<TestResult | null>(null)
  const [saving, setSaving] = useState(false)
  const [reindexing, setReindexing] = useState(false)
  const [reindexMsg, setReindexMsg] = useState('')

  useEffect(() => {
    api.getSettings().then((s) => {
      setForm(s)
      setApiKeyInput(s.gemini_api_key)
    })
    api.getModels().then((r) => {
      if (r.models?.length) setModels(r.models)
    }).catch(() => {})
  }, [])

  if (!form) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-md">
        <Loader2 className="w-6 h-6 animate-spin text-sky-500" />
      </div>
    )
  }

  async function handleTest() {
    if (!form) return
    setTesting(true)
    setTestResult(null)
    try {
      const res = await api.testKey(apiKeyInput || undefined, form.chat_model)
      setTestResult(res)
      if (res.available_chat_models?.length) {
        setModels(res.available_chat_models)
      }
      if (res.available_embedding_models?.length) {
        setEmbModels(res.available_embedding_models)
      }
      if (res.ok) {
        setForm((prev) =>
          prev
            ? {
                ...prev,
                chat_model: res.chat_model || prev.chat_model,
                vision_model: res.chat_model || prev.vision_model,
                embedding_model: res.embedding_ok && res.embedding_model ? res.embedding_model : prev.embedding_model,
              }
            : prev,
        )
      }
    } catch (e: any) {
      setTestResult({ ok: false, error: e?.message || 'Test failed' })
    } finally {
      setTesting(false)
    }
  }

  async function handleSave() {
    if (!form) return
    setSaving(true)
    try {
      const updated = await api.updateSettings({
        ...form,
        gemini_api_key: apiKeyInput,
      })
      onSaved(updated)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  async function handleReindex() {
    setReindexing(true)
    setReindexMsg('')
    try {
      if (apiKeyInput && !apiKeyInput.startsWith('••••')) {
        const updated = await api.updateSettings({ ...form!, gemini_api_key: apiKeyInput })
        setForm(updated)
        setApiKeyInput(updated.gemini_api_key)
        onSaved(updated)
      }
      const res = await api.reindex(notebookId)
      setReindexMsg(res.message)
    } catch (e: any) {
      setReindexMsg(`Error: ${e?.message || 'Failed'}`)
    } finally {
      setReindexing(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/25 backdrop-blur-md p-4">
      <div className="w-full max-w-lg liquid-glass-strong rounded-2xl overflow-hidden flex flex-col max-h-[90vh]">
        <div className="flex items-center justify-between px-5 py-4 border-b border-white/75">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Settings & Gemini API</h2>
            <p className="text-xs text-slate-500 mt-0.5">Configure your API key, models, chunking & grounding</p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-full text-slate-500 hover:text-slate-900 hover:bg-white/70 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          {/* API Key */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-medium text-slate-700 inline-flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-sky-600" /> Gemini API Key
              </label>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="text-[11px] text-sky-600 hover:text-sky-700 underline font-medium"
              >
                Get free key →
              </a>
            </div>
            <div className="flex gap-2">
              <div className="relative flex-1">
                <input
                  type={showKey ? 'text' : 'password'}
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  placeholder="AIzaSy..."
                  className="w-full px-3 py-2 pr-9 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs font-mono text-slate-800 placeholder-slate-400 focus:outline-none focus:border-sky-400"
                />
                <button
                  type="button"
                  onClick={() => setShowKey((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={testing}
                onClick={handleTest}
                className="water-drop px-4 py-2 rounded-2xl text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5 cursor-pointer shrink-0"
              >
                {testing && <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600" />}
                Test
              </button>
            </div>
            {testResult && (
              <div
                className={`p-2.5 rounded-2xl border text-xs flex items-start gap-2 ${
                  testResult.ok
                    ? 'bg-emerald-50/90 border-emerald-200 text-emerald-800'
                    : 'bg-rose-50/90 border-rose-200 text-rose-800'
                }`}
              >
                {testResult.ok ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-600" />
                )}
                <div>
                  {testResult.ok ? (
                    <>
                      <div className="font-semibold">
                        Connected to {testResult.chat_model}
                        {testResult.switched_chat_model ? ' (auto-selected for your key)' : ''}
                      </div>
                      <div className="text-[11px] opacity-85 mt-0.5">
                        Embeddings ({testResult.embedding_model}
                        {testResult.switched_embedding_model ? ', auto-selected' : ''}):{' '}
                        {testResult.embedding_ok ? `OK (${testResult.embedding_dim} dims)` : `Warning — ${testResult.embedding_error}`}
                      </div>
                    </>
                  ) : (
                    <span>{testResult.error}</span>
                  )}
                </div>
              </div>
            )}
            <p className="text-[11px] text-slate-500">
              Stored locally on your machine in <code>data/settings.json</code>. Never leaves your computer except directly to Google&apos;s Gemini API.
            </p>
          </div>

          {/* Models */}
          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Chat & Vision Model</label>
              <input
                list="gemini-models"
                value={form.chat_model}
                onChange={(e) => setForm({ ...form, chat_model: e.target.value, vision_model: e.target.value })}
                className="w-full px-3 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs text-slate-800 focus:outline-none focus:border-sky-400"
              />
              <datalist id="gemini-models">
                {models.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Embedding Model</label>
              <input
                list="gemini-emb-models"
                value={form.embedding_model}
                onChange={(e) => setForm({ ...form, embedding_model: e.target.value })}
                className="w-full px-3 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs text-slate-800 focus:outline-none focus:border-sky-400"
              />
              <datalist id="gemini-emb-models">
                {embModels.map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
            </div>
          </div>

          {/* RAG Parameters */}
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Chunk Size</label>
              <input
                type="number"
                min={300}
                max={4000}
                step={100}
                value={form.chunk_size}
                onChange={(e) => setForm({ ...form, chunk_size: Number(e.target.value) || 1000 })}
                className="w-full px-3 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs text-slate-800"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Overlap</label>
              <input
                type="number"
                min={0}
                max={800}
                step={20}
                value={form.chunk_overlap}
                onChange={(e) => setForm({ ...form, chunk_overlap: Number(e.target.value) || 180 })}
                className="w-full px-3 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs text-slate-800"
              />
            </div>
            <div>
              <label className="block text-[11px] font-medium text-slate-700 mb-1">Top-K Chunks</label>
              <input
                type="number"
                min={2}
                max={24}
                value={form.top_k}
                onChange={(e) => setForm({ ...form, top_k: Number(e.target.value) || 8 })}
                className="w-full px-3 py-2 rounded-2xl bg-white/80 border border-white/90 shadow-inner text-xs text-slate-800"
              />
            </div>
          </div>

          {/* Web Search toggle */}
          <label className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-white/60 border border-white/90 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                <Globe className="w-3.5 h-3.5 text-sky-600" /> Live Web Search (Internet)
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Let Gemini search Google in real time when your sources don&apos;t cover everything (Hybrid mode).
              </div>
            </div>
            <input
              type="checkbox"
              checked={form.web_search}
              onChange={(e) => setForm({ ...form, web_search: e.target.checked })}
              className="mt-1 accent-[#18181B] w-4 h-4"
            />
          </label>

          {/* Grounding toggle */}
          <label className="flex items-start justify-between gap-3 p-3 rounded-2xl bg-white/60 border border-white/90 cursor-pointer">
            <div>
              <div className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" /> Strict Source Grounding
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Turn ON to lock answers strictly to your uploaded/linked sources. Leave OFF for hybrid answers (sources + web/AI).
              </div>
            </div>
            <input
              type="checkbox"
              checked={form.strict_grounding}
              onChange={(e) => setForm({ ...form, strict_grounding: e.target.checked })}
              className="mt-1 accent-[#18181B] w-4 h-4"
            />
          </label>

          {/* Re-index embeddings */}
          <div className="flex items-center justify-between gap-3 p-3 rounded-2xl bg-white/60 border border-white/90">
            <div>
              <div className="text-xs font-semibold text-slate-800">Re-index Missing Embeddings</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {reindexMsg || 'Backfill vector embeddings for sources added before setting your key.'}
              </div>
            </div>
            <button
              type="button"
              disabled={reindexing}
              onClick={handleReindex}
              className="water-drop shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium text-slate-700 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${reindexing ? 'animate-spin text-sky-600' : ''}`} />
              Re-index
            </button>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3.5 border-t border-white/75 bg-white/40">
          <button
            onClick={onClose}
            className="px-4 py-2 rounded-2xl text-xs font-medium text-slate-600 hover:bg-white/70 transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            disabled={saving}
            onClick={handleSave}
            className="water-drop-primary inline-flex items-center gap-2 px-4 py-2 rounded-2xl text-xs font-semibold text-white cursor-pointer"
          >
            {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            Save Settings
          </button>
        </div>
      </div>
    </div>
  )
}
