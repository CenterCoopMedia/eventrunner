import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import './styles.css';
import { startRecentMessages } from 'shared/recentMessages';

startRecentMessages();

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Not part of the first load. A paste works without it; only the message is missing.
import('shared/pasteLimit').then((paste) => paste.startPasteLimitMessages()).catch(() => {});
