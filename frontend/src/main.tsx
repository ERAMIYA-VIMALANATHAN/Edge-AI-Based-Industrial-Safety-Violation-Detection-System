import { createRoot } from 'react-dom/client';
import App from './App';
import './index.css';
import { setAuthTokenGetter } from './api/custom-fetch';

// Attach the session token to every API request automatically
setAuthTokenGetter(() => localStorage.getItem("auth_token"));

createRoot(document.getElementById('root')!).render(<App />);
