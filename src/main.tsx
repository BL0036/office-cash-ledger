performance.mark('ledger:js-start');
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

// Offline use / installable app: register the service worker (public/sw.js)
// only in the real built app, never in `npm run dev`.
if ('serviceWorker' in navigator && import.meta.env.PROD) {
  // If an offline helper from an earlier version already controls this page, a
  // later "controllerchange" means a NEW version was downloaded in the
  // background: tell the app so it can offer a Reload button (never an
  // automatic reload - that could discard a half-typed entry). On the very
  // first install there is no earlier controller, so nothing is announced.
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) window.dispatchEvent(new Event('app-update-ready'));
  });
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .catch((err) => console.warn('Offline mode could not start:', err));
  });
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
