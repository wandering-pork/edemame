import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
// Order matters: brand overrides, then typography, then Tailwind (see styles/brand.css).
import './styles/brand.css';
import './styles/typography.css';
import './styles/tailwind.css';

const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
