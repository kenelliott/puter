import { useState } from 'react'
import { Alert, Button, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, TextField } from '@mui/material'
import { PanelRight } from 'lucide-react'
import { extensionId, pairingCode } from '../../shared/edge'

export function EdgeAccess() {
  const [open, show] = useState(false)
  const [id, setId] = useState('')
  const [state, setState] = useState<'ready' | 'working' | 'error' | 'revoked'>('ready')
  const [code, setCode] = useState('')
  const busy = state === 'working'
  function close() {
    show(false)
    setState('ready')
    setId('')
    setCode('')
  }
  async function change(action: 'issue' | 'revoke') {
    setState('working')
    setCode('')
    try {
      const response = await fetch('/api/edge/access', {
        method: 'POST', headers: { 'X-Puter-Client': 'local', 'Content-Type': 'application/json' },
        body: JSON.stringify(action === 'issue' ? { action, extensionId: id } : { action }),
        cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(5000),
      })
      if (!response.ok) throw new Error()
      if (action === 'issue') setCode(pairingCode.parse((await response.json()).code))
      setState(action === 'issue' ? 'ready' : 'revoked')
    } catch {
      setState('error')
    }
  }
  return <>
    <IconButton aria-label="Edge sidebar" title="Edge sidebar" onClick={() => show(true)}><PanelRight size={18} /></IconButton>
    <Dialog open={open} onClose={busy ? undefined : close} fullWidth maxWidth="xs" aria-labelledby="edge-access">
      <DialogTitle id="edge-access">Edge sidebar</DialogTitle>
      <DialogContent>
        <p>Use the extension ID shown in your Puter sidebar. A new code disconnects the previous session.</p>
        <TextField fullWidth label="Extension ID" value={id} disabled={busy}
          onChange={event => { setId(event.target.value.trim()); setCode(''); setState('ready') }} />
        <Button disabled={busy || !extensionId.safeParse(id).success} onClick={() => void change('issue')}>Create pairing code</Button>
        {code && <TextField fullWidth value={code} label="One-time code" margin="normal"
          helperText="Paste into the sidebar within five minutes. Keep this code private."
          slotProps={{ htmlInput: { readOnly: true, onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select() } }} />}
        {state === 'revoked' && <Alert severity="success">Sidebar access revoked.</Alert>}
        {state === 'error' && <Alert severity="error">Open Puter at http://127.0.0.1:5173 and retry.</Alert>}
      </DialogContent>
      <DialogActions>
        <Button disabled={busy} color="error" onClick={() => void change('revoke')}>Revoke access</Button>
        <Button disabled={busy} onClick={close}>Close</Button>
      </DialogActions>
    </Dialog>
  </>
}
