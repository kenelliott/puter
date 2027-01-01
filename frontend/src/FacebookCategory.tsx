import { TextField } from '@mui/material'
import { facebookCategories } from '../../shared/facebook-categories'

export function FacebookCategoryOptions({ placeholder = 'Choose a category' }: { placeholder?: string }) {
  return <>
    <option value="">{placeholder}</option>
    {Object.entries(facebookCategories).map(([group, options]) => (
      <optgroup key={group} label={group}>
        {options.map(option => <option key={option} value={option}>{option}</option>)}
      </optgroup>
    ))}
  </>
}

export function FacebookCategoryField({ current, onChange }: {
  current?: string | null
  onChange?: (value: string) => void
}) {
  return (
    <TextField select name="facebookCategory" label="Facebook category" defaultValue={current ?? ''}
      onChange={event => onChange?.(event.target.value)}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
      <FacebookCategoryOptions />
    </TextField>
  )
}
