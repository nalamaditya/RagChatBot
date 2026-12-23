export type SourceType =
  | 'youtube'
  | 'webpage'
  | 'pdf'
  | 'docx'
  | 'pptx'
  | 'spreadsheet'
  | 'image'
  | 'text'

export type ChatMode = 'grounded' | 'summary' | 'takeaways' | 'quiz' | 'compare'

export interface Notebook {
  id: string
  name: string
  description: string
  created_at: string
  updated_at: string
  source_count: number
  message_count: number
  total_chunks: number
}

export interface SourceItem {
  id: string
  notebook_id: string
  title: string
  source_type: SourceType
  origin: string
  group_id: string
  group_title: string
  status: 'processing' | 'ready' | 'error'
  progress_msg: string
  error_msg: string
  selected: boolean
  chunk_count: number
  char_count: number
  has_embeddings: boolean
  preview: string
  full_text?: string
  file_path: string
  metadata: Record<string, any>
  created_at: string
}

export interface SourceChunk {
  id: string
  source_id: string
  chunk_index: number
  content: string
  token_estimate: number
  metadata: Record<string, any>
  has_embedding: boolean
}

export interface Citation {
  number: number
  chunk_id: string
  source_id: string
  source_title: string
  source_type: SourceType
  group_title: string
  origin: string
  url: string
  label: string
  excerpt: string
  full_content: string
  chunk_index: number
  metadata: Record<string, any>
  score?: number | null
  semantic_score?: number | null
  keyword_score?: number | null
  methods: string[]
}

export interface ChatAttachment {
  name: string
  url: string
  mime: string
}

export interface ChatSession {
  id: string
  notebook_id: string
  title: string
  created_at: string
  updated_at: string
  message_count: number
}

export interface MessageEvaluation {
  retrieval_quality: number
  context: number
  answer_accuracy: number
  faithfulness: number
  overall: number
  source_mode?: string
  excerpts_used?: number
}

export interface ChatMessage {
  id: string
  notebook_id: string
  chat_id?: string
  role: 'user' | 'assistant'
  content: string
  mode: ChatMode
  citations: Citation[]
  attachments: ChatAttachment[]
  evaluation?: MessageEvaluation | null
  created_at: string
}

export interface Settings {
  gemini_api_key: string
  has_api_key: boolean
  chat_model: string
  vision_model: string
  embedding_model: string
  chunk_size: number
  chunk_overlap: number
  top_k: number
  strict_grounding: boolean
  web_search: boolean
  show_evaluation: boolean
  playlist_max_videos: number
  temperature: number
}

export interface TestResult {
  ok: boolean
  error?: string
  chat_model?: string
  switched_chat_model?: boolean
  reply?: string
  embedding_ok?: boolean
  embedding_model?: string
  switched_embedding_model?: boolean
  embedding_dim?: number
  embedding_error?: string
  available_chat_models?: string[]
  available_embedding_models?: string[]
}
