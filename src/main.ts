import '@fontsource-variable/geist';
import '@fontsource/literata/400.css';
import './ui/app.css';
import { mount } from 'svelte';
import App from './ui/App.svelte';
import { app } from './ui/app.svelte.ts';
import { registerServiceWorker } from './ui/share.ts';

mount(App, { target: document.querySelector<HTMLDivElement>('#app')! });

if (import.meta.env.PROD) registerServiceWorker();
if (new URLSearchParams(location.search).has('share')) {
  history.replaceState(null, '', location.pathname);
  app.openShared();
}
