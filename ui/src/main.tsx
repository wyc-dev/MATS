import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { firstReader, I18nProvider } from './i18n';
import { AppProvider } from './state';
import './styles/tokens.css';
import './styles/app.css';
import './styles/sky.css';

const root = document.getElementById('root');
if (!root) throw new Error('#root is missing');

createRoot(root).render(
  <StrictMode>
    <I18nProvider first={await firstReader()}>
      <AppProvider>
        <App />
      </AppProvider>
    </I18nProvider>
  </StrictMode>,
);
