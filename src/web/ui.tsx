/**
 * Blipse's small UI kit: plain HTML + CSS, with Base UI only where behaviour is hard to get right
 * (modal dialogs and the drawer: focus trap, scroll lock, Escape, outside click; the segmented control's keyboard).
 * Same component names and props the app used with Astryx, so App.tsx barely changed.
 */
import { useId, type CSSProperties, type ReactNode } from 'react'
import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { ToggleGroup } from '@base-ui/react/toggle-group'
import { Toggle } from '@base-ui/react/toggle'

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ')
const space = (n?: number) => (n === undefined ? undefined : `${n * 4}px`)

export function Button(p: { label: string; variant?: 'primary' | 'ghost' | 'destructive' | 'secondary'; size?: 'sm' | 'md'; type?: 'button' | 'submit'; onClick?: () => void; disabled?: boolean }) {
  return (
    <button type={p.type ?? 'button'} className={cx('btn', p.variant && `btn-${p.variant}`, p.size === 'sm' && 'btn-sm')} onClick={p.onClick} disabled={p.disabled}>
      {p.label}
    </button>
  )
}

type FieldProps = { label: string; value: string; onChange: (v: string) => void; isLabelHidden?: boolean; isOptional?: boolean; placeholder?: string }

export function TextInput(p: FieldProps & { type?: string; hasAutoFocus?: boolean; hasClear?: boolean; size?: 'sm' | 'md' }) {
  const id = useId()
  return (
    <div className={cx('field', p.size === 'sm' && 'field-sm')}>
      <label htmlFor={id} className={cx('field-label', p.isLabelHidden && 'sr-only')}>{p.label}{p.isOptional && <span className="muted"> (optional)</span>}</label>
      <div className="input-wrap">
        <input id={id} className="input" type={p.type ?? 'text'} value={p.value} placeholder={p.placeholder} autoFocus={p.hasAutoFocus} onChange={(e) => p.onChange(e.target.value)} />
        {p.hasClear && p.value && <button type="button" className="input-clear" aria-label="Clear" onClick={() => p.onChange('')}>✕</button>}
      </div>
    </div>
  )
}

export function TextArea(p: FieldProps) {
  const id = useId()
  return (
    <div className="field">
      <label htmlFor={id} className={cx('field-label', p.isLabelHidden && 'sr-only')}>{p.label}{p.isOptional && <span className="muted"> (optional)</span>}</label>
      <textarea id={id} className="input textarea" rows={3} value={p.value} placeholder={p.placeholder} onChange={(e) => p.onChange(e.target.value)} />
    </div>
  )
}

export const Badge = ({ label, variant = 'neutral' }: { label: string; variant?: string }) => <span className={`badge badge-${variant}`}>{label}</span>

export const Token = ({ label, color = 'default' }: { label: string; size?: string; color?: string }) => <span className={`token token-${color}`}>{label}</span>

export function Text({ type, as: As = 'span', style, children }: { type?: 'supporting' | 'label' | 'body'; as?: 'span' | 'p' | 'div'; style?: CSSProperties; children: ReactNode }) {
  return <As className={cx(type === 'supporting' && 'muted', type === 'label' && 'label')} style={style}>{children}</As>
}

export const Heading = ({ level = 2, children }: { level?: 1 | 2 | 3 | 4; children: ReactNode }) => {
  const H = `h${level}` as 'h2'
  return <H className={`heading h${level}`}>{children}</H>
}

export const VStack = ({ gap, padding, children }: { gap?: number; padding?: number; children: ReactNode }) => (
  <div className="stack" style={{ gap: space(gap), padding: space(padding) }}>{children}</div>
)
export const HStack = ({ gap, children }: { gap?: number; children: ReactNode }) => (
  <div className="hstack" style={{ gap: space(gap) }}>{children}</div>
)

export const Spinner = ({ size = 'md' }: { size?: 'sm' | 'md' | 'lg' | 'xl' }) => <span className={`spinner spinner-${size}`} role="status" aria-label="Loading" />

export function EmptyState({ title, description, actions, isCompact }: { title: string; description?: string; actions?: ReactNode; isCompact?: boolean }) {
  return (
    <div className={cx('empty', isCompact && 'empty-compact')}>
      <div className="label">{title}</div>
      {description && <p className="muted">{description}</p>}
      {actions}
    </div>
  )
}

export function Banner({ status, title, description }: { status: 'error' | 'warning' | 'info'; title: string; description?: string; collapsible?: boolean }) {
  return (
    <div className={`banner banner-${status}`} role={status === 'error' ? 'alert' : 'status'}>
      <div className="label">{title}</div>
      {description && <div className="banner-desc">{description}</div>}
    </div>
  )
}

export function SegmentedControl({ value, onChange, label, children }: { value: string; onChange: (v: string) => void; label: string; size?: string; children: ReactNode }) {
  return (
    <ToggleGroup className="segmented" aria-label={label} value={[value]} onValueChange={(v) => v[0] && onChange(String(v[0]))}>
      {children}
    </ToggleGroup>
  )
}
export const SegmentedControlItem = ({ value, label }: { value: string; label: string }) => (
  <Toggle className="segment" value={value}>{label}</Toggle>
)

/** A modal dialog (centered) or drawer (from the right). */
function Modal({ kind, isOpen, onOpenChange, label, width, children }: { kind: 'dialog' | 'drawer'; isOpen: boolean; onOpenChange: (o: boolean) => void; label?: string; width?: number; children: ReactNode }) {
  return (
    <BaseDialog.Root open={isOpen} onOpenChange={(o) => onOpenChange(o)}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="backdrop" />
        <BaseDialog.Popup className={kind} aria-label={label} style={{ width: width ? `min(${width}px, 100vw)` : undefined }}>
          {children}
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

function ModalHeader({ title, subtitle, divider }: { title: string; subtitle?: string; divider?: boolean }) {
  return (
    <div className={cx('modal-head', divider && 'modal-divider')}>
      <div>
        <BaseDialog.Title className="modal-title">{title}</BaseDialog.Title>
        {subtitle && <BaseDialog.Description className="muted">{subtitle}</BaseDialog.Description>}
      </div>
      <BaseDialog.Close className="modal-close" aria-label="Close">✕</BaseDialog.Close>
    </div>
  )
}

export const Drawer = (p: { isOpen: boolean; onOpenChange: (o: boolean) => void; label?: string; width?: number; children: ReactNode }) => <Modal kind="drawer" {...p} />
export const DrawerHeader = (p: { title: string; subtitle?: string; onOpenChange?: (o: boolean) => void; hasDivider?: boolean }) => <ModalHeader title={p.title} subtitle={p.subtitle} divider={p.hasDivider} />
export const Dialog = (p: { isOpen: boolean; onOpenChange: (o: boolean) => void; width?: number; children: ReactNode }) => <Modal kind="dialog" {...p} />
export const DialogHeader = (p: { title: string; subtitle?: string; onOpenChange?: (o: boolean) => void }) => <ModalHeader title={p.title} subtitle={p.subtitle} />
