import React from 'react';
import ReactDOM from 'react-dom/client';
import './index.css';

const workspace = !!document.querySelector('meta[name="livex-workspace"]');
// Separate import boundaries keep Vite's CSS preload list scoped to each entry.
const App = workspace ? React.lazy(() => import('./workspace/Workspace')) : React.lazy(() => import('./App'));

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <React.Suspense fallback={<p role="status" className="p-6">正在连接 Concourse AI…</p>}><App /></React.Suspense>
  </React.StrictMode>
);
