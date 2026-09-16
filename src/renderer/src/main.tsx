import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/globals.css';
import App from './App';
import { startApp } from './lib/bootstrap';

const root = document.getElementById('root');
if (!root) throw new Error('#root missing');

// Events, router, theme, shortcuts and the initial load are wired once, outside React (StrictMode double-mounts effects).
startApp();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
