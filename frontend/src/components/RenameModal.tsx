import { useEffect, useRef, useState } from 'react'
import { Pencil, X } from 'lucide-react'

interface Props {
  title: string
  initialValue: string
  placeholder?: string
  onSave: (newName: string) => void
  onCancel: () => void
}

export function RenameModal({
  title,
  initialValue,
  placeholder = 'Enter new name…',
  onSave,
  onCancel,
}: Props) {
  const [value, setValue] = useState(initialValue)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onCancel])

  function submit() {
    const trimmed = value.trim()
    if (!trimmed) return
    onSave(trimmed)
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-modal-backdrop backdrop-blur-sm p-4"
      onClick={onCancel}
    >
      <div
        className="w-full max-w-sm liquid-glass-strong rounded-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-5 py-4 flex items-center justify-between border-b b-subtle">
          <div className="flex items-center gap-2">
            <Pencil className="w-4 h-4 t-primary" />
            <h3 className="text-sm font-semibold t-primary">{title}</h3>
          </div>
          <button
            onClick={onCancel}
            className="p-1 rounded-lg t-muted hover:bg-[var(--bg-soft)] transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          <input
            ref={inputRef}
            type="text"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && submit()}
            placeholder={placeholder}
            className="surface-input w-full px-3.5 py-2.5 rounded-xl text-sm"
          />
        </div>

        <div className="flex items-center justify-end gap-2 px-5 py-3 border-t b-subtle bg-soft">
          <button
            onClick={onCancel}
            className="px-3.5 py-1.5 rounded-xl text-xs font-medium t-secondary hover:bg-[var(--bg-soft-hover)] transition cursor-pointer"
          >
            Cancel
          </button>
          <button
            disabled={!value.trim()}
            onClick={submit}
            className="water-drop-primary px-4 py-1.5 rounded-xl text-xs font-semibold disabled:opacity-50 cursor-pointer"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  )
}
