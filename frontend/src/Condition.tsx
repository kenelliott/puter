import { TextField } from '@mui/material'
import { conditionChoice, listingCondition } from '../../shared/review'

export function ConditionOptions() {
  return <>
    <option value="" disabled hidden>Select condition</option>
    {listingCondition.options.map(option => <option key={option} value={option}>{option}</option>)}
  </>
}

export function ConditionField({ current = null }: { current?: string | null }) {
  const choice = conditionChoice(current)
  return (
    <TextField select name="condition" label="Condition" defaultValue={choice}
      helperText={current && !choice ? 'Previous condition: ' + current : undefined}
      slotProps={{ select: { native: true }, inputLabel: { shrink: true } }}>
      <ConditionOptions />
    </TextField>
  )
}
