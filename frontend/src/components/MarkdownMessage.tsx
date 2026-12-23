import { useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import rehypeKatex from 'rehype-katex'
import 'katex/dist/katex.min.css'
import { Check, Copy } from 'lucide-react'
import type { Citation } from '../types'

interface Props {
  content: string
  citations: Citation[]
  onCitationClick: (citation: Citation) => void
}

function CodeBlock({ children, className }: { children: React.ReactNode; className?: string }) {
  const [copied, setCopied] = useState(false)
  const text = String(children).replace(/\n$/, '')
  const isInline = !className && !text.includes('\n')
  if (isInline) {
    return <code>{children}</code>
  }
  const lang = (className || '').replace('language-', '')
  return (
    <div className="relative group my-3">
      <div className="flex items-center justify-between px-3 py-1.5 border border-b-0 rounded-t-xl text-[11px] t-muted b-strong" style={{ background: 'var(--prose-header-bar)' }}>
        <span className="font-medium">{lang || 'code'}</span>
        <button
          type="button"
          onClick={() => {
            navigator.clipboard.writeText(text)
            setCopied(true)
            setTimeout(() => setCopied(false), 1500)
          }}
          className="inline-flex items-center gap-1 hover:text-slate-900 transition cursor-pointer"
        >
          {copied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre className="!mt-0 !rounded-t-none">
        <code className={className}>{children}</code>
      </pre>
    </div>
  )
}

/** Normalize LaTeX delimiters (\[...\], \(...\), \begin{...}, and standalone $...$) for remark-math + KaTeX. */
function normalizeMathBlocks(md: string): string {
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part
      // 1. Convert \[ ... \] display math and \( ... \) inline math
      let out = part.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner) => `\n\n$$\n${inner.trim()}\n$$\n\n`)
      out = out.replace(/\\\(([^\n]+?)\\\)/g, (_m, inner) => `$${inner.trim()}$`)
      // 2. Ensure $$...$$ on one line becomes multi-line block for remark-math
      out = out.replace(/\$\$([\s\S]*?)\$\$/g, (_m, inner) => `\n\n$$\n${inner.trim()}\n$$\n\n`)
      // 3. Wrap bare \begin{aligned|cases|pmatrix|bmatrix|matrix|vmatrix|equation|gather} blocks if not already in $$
      out = out.replace(
        /(^|\n)[ \t]*(\\begin\{(aligned|cases|pmatrix|bmatrix|matrix|vmatrix|equation\*?|gather\*?)\}[\s\S]*?\\end\{\3\})[ \t]*(?=\n|$)/g,
        (_m, lead, env) => `${lead}\n$$\n${env.trim()}\n$$\n`,
      )
      // 4. Upgrade standalone $...$ lines containing tall math operators to display math $$...$$
      out = out.replace(
        /^[ \t]*\$([^$\n]*(?:\\frac|\\dfrac|\\int|\\sum|\\prod|\\lim|\\sqrt|\\binom|\\begin\{|\\boxed|\\partial|\\nabla)[^$\n]*)\$[ \t]*$/gm,
        (_m, inner) => `\n$$\n${inner.trim()}\n$$\n`,
      )
      return out
    })
    .join('')
}

/** Transform [1] or [2] inside markdown text into custom citation links so ReactMarkdown renders interactive pills. */
function injectCitationLinks(md: string, citations: Citation[]): string {
  if (!citations.length) return md
  const validNums = new Set(citations.map((c) => c.number))
  // Avoid touching markdown links [text](url) or fenced code blocks
  const parts = md.split(/(```[\s\S]*?```|`[^`\n]+`)/g)
  return parts
    .map((part, i) => {
      if (i % 2 === 1) return part
      return part.replace(/\[(\d+)\](?!\()/g, (full, numStr) => {
        const n = Number(numStr)
        if (!validNums.has(n)) return full
        return `[${n}](#cite-${n})`
      })
    })
    .join('')
}

export function MarkdownMessage({ content, citations, onCitationClick }: Props) {
  const citationMap = new Map(citations.map((c) => [c.number, c]))
  const processed = injectCitationLinks(normalizeMathBlocks(content), citations)

  return (
    <div className="rag-prose">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkMath]}
        rehypePlugins={[rehypeKatex]}
        components={{
          code: ({ className, children }) => <CodeBlock className={className}>{children}</CodeBlock>,
          a: ({ href, children }) => {
            if (href && href.startsWith('#cite-')) {
              const num = Number(href.replace('#cite-', ''))
              const c = citationMap.get(num)
              if (c) {
                return (
                  <button
                    type="button"
                    onClick={() => onCitationClick(c)}
                    title={`${c.label}\n${c.excerpt.slice(0, 180)}`}
                    className="cite-pill inline-flex items-center justify-center min-w-[1.25rem] h-[1.25rem] px-1 mx-0.5 -translate-y-[1px] text-[10.5px] font-semibold rounded-md transition cursor-pointer align-middle"
                  >
                    {num}
                  </button>
                )
              }
            }
            return (
              <a href={href} target="_blank" rel="noopener noreferrer">
                {children}
              </a>
            )
          },
        }}
      >
        {processed}
      </ReactMarkdown>
    </div>
  )
}
