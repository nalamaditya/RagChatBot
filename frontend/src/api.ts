import type {
  ChatMessage,
  ChatMode,
  ChatSession,
  Citation,
  Notebook,
  Settings,
  SourceChunk,
  SourceItem,
  TestResult,
} from './types'

const BASE = '/api'

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init)
  if (!res.ok) {
    let msg = `Request failed (${res.status})`
    try {
      const data = await res.json()
      if (data?.detail) msg = typeof data.detail === 'string' ? data.detail : JSON.stringify(data.detail)
    } catch {
      const txt = await res.text()
      if (txt) msg = txt
    }
    throw new Error(msg)
  }
  return res.json()
}

export const api = {
  // Settings
  getSettings: () => req<Settings>('/settings'),
  updateSettings: (updates: Partial<Settings>) =>
    req<Settings>('/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    }),
  testKey: (api_key?: string, model?: string) =>
    req<TestResult>('/settings/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key, model }),
    }),
  getModels: () => req<{ models: string[]; live: boolean }>('/models'),

  // Notebooks
  listNotebooks: () => req<{ notebooks: Notebook[] }>('/notebooks'),
  createNotebook: (name: string, description = '') =>
    req<{ notebook: Notebook }>('/notebooks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description }),
    }),
  updateNotebook: (id: string, name: string, description?: string) =>
    req<{ notebook: Notebook }>(`/notebooks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, description }),
    }),
  deleteNotebook: (id: string) => req<{ deleted: boolean }>(`/notebooks/${id}`, { method: 'DELETE' }),

  // Sources
  listSources: (notebookId: string) => req<{ sources: SourceItem[] }>(`/notebooks/${notebookId}/sources`),
  getSource: (sourceId: string) => req<{ source: SourceItem; chunks: SourceChunk[] }>(`/sources/${sourceId}`),
  toggleSource: (sourceId: string, selected: boolean) =>
    req<{ source: SourceItem }>(`/sources/${sourceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selected }),
    }),
  renameSource: (sourceId: string, title: string) =>
    req<{ source: SourceItem }>(`/sources/${sourceId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  toggleAllSources: (notebookId: string, selected: boolean) =>
    req<{ sources: SourceItem[] }>(`/notebooks/${notebookId}/sources/toggle-all`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selected }),
    }),
  deleteSource: (sourceId: string) => req<{ deleted: boolean }>(`/sources/${sourceId}`, { method: 'DELETE' }),
  ingestUrl: (notebook_id: string, url: string, max_videos?: number) =>
    req<{ kind: string; playlist_title?: string; count?: number; sources: SourceItem[] }>('/sources/url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notebook_id, url, max_videos }),
    }),
  ingestText: (notebook_id: string, title: string, content: string) =>
    req<{ sources: SourceItem[] }>('/sources/text', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notebook_id, title, content }),
    }),
  uploadFiles: (notebookId: string, files: File[]) => {
    const fd = new FormData()
    fd.append('notebook_id', notebookId)
    for (const f of files) fd.append('files', f)
    return req<{ sources: SourceItem[] }>('/sources/upload', { method: 'POST', body: fd })
  },
  reindex: (notebookId: string) =>
    req<{ updated: number; message: string }>(`/notebooks/${notebookId}/reindex`, { method: 'POST' }),

  // Chats & Messages
  listChats: (notebookId: string) => req<{ chats: ChatSession[] }>(`/notebooks/${notebookId}/chats`),
  createChat: (notebookId: string, title = 'New Chat') =>
    req<{ chat: ChatSession }>(`/notebooks/${notebookId}/chats`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  renameChat: (chatId: string, title: string) =>
    req<{ chat: ChatSession }>(`/chats/${chatId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  deleteChat: (chatId: string) => req<{ deleted: boolean }>(`/chats/${chatId}`, { method: 'DELETE' }),
  listChatMessages: (chatId: string) => req<{ messages: ChatMessage[] }>(`/chats/${chatId}/messages`),
  clearChatMessages: (chatId: string) => req<{ cleared: boolean }>(`/chats/${chatId}/messages`, { method: 'DELETE' }),
  listMessages: (notebookId: string) => req<{ messages: ChatMessage[] }>(`/notebooks/${notebookId}/messages`),
  clearMessages: (notebookId: string) => req<{ cleared: boolean }>(`/notebooks/${notebookId}/messages`, { method: 'DELETE' }),

  // Streaming Chat
  async streamChat(
    params: {
      notebookId: string
      chatId?: string
      question: string
      mode: ChatMode
      sourceIds?: string[]
      strictGrounding?: boolean
      webSearch?: boolean
      images?: File[]
    },
    handlers: {
      onUserMessage?: (msg: ChatMessage) => void
      onCitations?: (citations: Citation[]) => void
      onToken?: (token: string) => void
      onDone?: (msg: ChatMessage) => void
      onError?: (err: string, msg?: ChatMessage) => void
    },
    signal?: AbortSignal,
  ) {
    const fd = new FormData()
    fd.append('notebook_id', params.notebookId)
    if (params.chatId) fd.append('chat_id', params.chatId)
    fd.append('question', params.question)
    fd.append('mode', params.mode)
    if (params.sourceIds) fd.append('source_ids_json', JSON.stringify(params.sourceIds))
    if (params.strictGrounding !== undefined) fd.append('strict_grounding', String(params.strictGrounding))
    if (params.webSearch !== undefined) fd.append('web_search', String(params.webSearch))
    for (const img of params.images ?? []) fd.append('images', img)

    const res = await fetch(`${BASE}/chat/stream`, { method: 'POST', body: fd, signal })
    if (!res.ok || !res.body) {
      throw new Error(`Chat stream failed (${res.status})`)
    }

    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const blocks = buffer.split('\n\n')
      buffer = blocks.pop() || ''

      for (const block of blocks) {
        const lines = block.split('\n')
        let event = 'message'
        let dataStr = ''
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim()
          else if (line.startsWith('data:')) dataStr += line.slice(5).trim()
        }
        if (!dataStr) continue
        try {
          const payload = JSON.parse(dataStr)
          if (event === 'user_message') handlers.onUserMessage?.(payload)
          else if (event === 'citations') handlers.onCitations?.(payload.citations || [])
          else if (event === 'token') handlers.onToken?.(payload.text || '')
          else if (event === 'done') handlers.onDone?.(payload.message)
          else if (event === 'error') handlers.onError?.(payload.error || 'Unknown error', payload.message)
        } catch {
          // ignore malformed SSE fragment
        }
      }
    }
  },
}
