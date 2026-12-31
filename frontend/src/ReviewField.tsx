import { createContext, useContext, useId, type AriaAttributes, type ReactNode } from 'react'
import type { ZodError } from 'zod'
import type { Review } from '../../shared/listing'

export type FieldName = keyof Review | `parcel.${keyof Review['parcel']}` | 'photos'
type Issues = Partial<Record<FieldName, string>>
const ErrorContext = createContext<Issues>({})

export function ReviewErrors({ error, multiple, children }: {
  error?: ZodError
  multiple: boolean
  children: ReactNode
}) {
  const errors: Issues = {}
  if (multiple) errors.photos = 'Start a separate listing for each product.'
  for (const issue of error?.issues ?? []) {
    const path = issue.path.join('.') as FieldName
    errors[path] ??= issue.message
  }
  return <ErrorContext value={errors}>{children}</ErrorContext>
}

/** Keep help text outside the label so it describes the control without changing its name. */
export function Field({ name, children }: {
  name: FieldName
  children: (props: AriaAttributes) => ReactNode
}) {
  const error = useContext(ErrorContext)[name]
  const id = useId()
  return (
    <div className="review-field">
      {children(error ? { 'aria-invalid': true, 'aria-describedby': id } : {})}
      {error && <span className="field-error" id={id}>{error}</span>}
    </div>
  )
}
