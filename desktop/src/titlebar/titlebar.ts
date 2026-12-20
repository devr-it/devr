const params = new URLSearchParams(window.location.search);
document.body.dataset.platform = params.get('platform') ?? '';
document.getElementById('host')!.textContent = params.get('host') ?? '';

const bridge = (window as unknown as { devrTitlebar?: { openMenu(): void } }).devrTitlebar;
document.getElementById('menu')!.addEventListener('click', () => bridge?.openMenu());
export {};
