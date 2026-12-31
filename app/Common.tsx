'use client'
import { useLayoutEffect, useRef } from 'react'
import { X, ChevronDown } from 'lucide-react'

export function Modal({
  title,
  close,
  children,
  wide = false,
  busy = false,
}: {
  title: string
  close: () => void
  children: React.ReactNode
  wide?: boolean
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    const old = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    el.showModal()
    el.scrollTop = 0
    return () => {
      el.close()
      document.body.style.overflow = old
    }
  }, [])
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={'modal' + (wide ? ' wide' : '')}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) close()
      }}
    >
      <div className="dialog-inner">
        <div className="dialog-header">
          <h2>{title}</h2>
          <button disabled={busy} className="icon-btn" aria-label="Close" onClick={close}>
            <X />
          </button>
        </div>
        {children}
      </div>
    </dialog>
  )
}
export function Select({
  value,
  change,
  options,
  label,
  icon,
  compact,
}: {
  value: string
  change: (s: string) => void
  options: string[][]
  label: string
  icon?: React.ReactNode
  compact?: string
}) {
  return (
    <label
      className={compact ? 'choice compact-label' : 'choice'}
      title={options.find((o) => o[0] === value)?.[1]}
    >
      {icon}
      <span>{compact || options.find((o) => o[0] === value)?.[1]}</span>
      <ChevronDown size={16} />
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  )
}
export const errorText = (e: unknown) =>
  e instanceof Error ? e.message : 'Something went wrong. Try again.'
