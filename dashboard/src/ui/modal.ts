export interface ModalHandle { el: HTMLDialogElement; close: () => void }

export function openModal(html: string, onClose?: () => void): ModalHandle {
  const el = document.createElement('dialog');
  el.innerHTML = html;
  document.body.append(el);
  const close = () => {
    if (el.open) el.close();
  };
  el.addEventListener('close', () => {
    onClose?.();
    el.remove();
  });
  el.addEventListener('click', (e) => {
    if (e.target === el) close(); // backdrop
  });
  el.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', close));
  el.showModal();
  return { el, close };
}
