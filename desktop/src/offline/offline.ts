/* Shown in the Studio area when the server cannot be loaded. "Try Again" navigates back to the server. */
const params = new URLSearchParams(window.location.search);
const server = params.get('url') ?? '';
let host = server;

try {
  host = new URL(server).host;
} catch {
  // keep raw
}

document.getElementById('server')!.textContent = host ? `(${host})` : '';
document.getElementById('detail')!.textContent = params.get('error') ?? '';
document.getElementById('hint')!.textContent = navigator.platform.startsWith('Mac')
  ? 'To use a different server, choose Devr › Settings.'
  : 'To use a different server, open the menu and choose Settings.';

const retry = document.getElementById('retry') as HTMLAnchorElement;

if (/^https?:\/\//.test(server)) {
  retry.href = server;
}
export {};
