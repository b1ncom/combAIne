import { createRoot } from 'react-dom/client'
import { App } from './App.tsx'
import './styles.css'

if (navigator.userAgent.includes('Electron')) document.documentElement.classList.add('electron')

createRoot(document.getElementById('root')!).render(<App />)
