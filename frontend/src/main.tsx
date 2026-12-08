import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import App from './App'
import { initializeConsole } from './console'
import './theme.css'
import './styles.css'
import './welcome.css'
import './admin.css'

// The existing console controller owns live values after the initial React mount.
// Keeping that boundary also preserves unsaved edits during SSE state updates.
flushSync(() => createRoot(document.getElementById('root')!).render(<App />))
initializeConsole()
