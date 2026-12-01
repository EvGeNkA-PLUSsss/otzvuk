/** DOM-хелперы: выборка, тосты, модальные окна, файлы. */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function el(tag, attrs = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'dataset') Object.assign(node.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') node.addEventListener(key.slice(2), value);
    else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/* --------------------------------- тосты -------------------------------- */

let toastTimer = null;

export function toast(message, { type = 'info', timeout = 4200 } = {}) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const node = el('div', { class: `toast toast--${type}`, role: 'status' }, [
    el('span', { class: 'toast__dot' }),
    el('span', { class: 'toast__text', text: message }),
  ]);
  host.append(node);
  requestAnimationFrame(() => node.classList.add('is-in'));
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    node.classList.remove('is-in');
    setTimeout(() => node.remove(), 260);
  }, timeout);
}

/* -------------------------------- модалка ------------------------------- */

/**
 * Универсальное модальное окно.
 * @param {{title:string, message?:string, fields?:Array, confirmText?:string, cancelText?:string, danger?:boolean}} opts
 * @returns {Promise<{confirmed:boolean, values:Record<string,string>}>}
 */
export function openModal(opts) {
  const dialog = document.getElementById('modal');
  const form = dialog.querySelector('.modal-form');
  const title = dialog.querySelector('.modal-title');
  const body = dialog.querySelector('.modal-body');
  const actions = dialog.querySelector('.modal-actions');
  clear(body);
  clear(actions);
  title.textContent = opts.title || '';
  if (opts.message) body.append(el('p', { class: 'modal-message', text: opts.message }));

  const values = {};
  const fields = opts.fields || [];
  for (const field of fields) {
    const id = 'mf_' + field.name;
    const wrap = el('label', { class: 'field', for: id });
    wrap.append(el('span', { class: 'field__label', text: field.label }));
    let input;
    if (field.type === 'textarea') {
      input = el('textarea', { id, class: 'input input--area', rows: field.rows || 4, placeholder: field.placeholder || '' });
      input.value = field.value || '';
    } else if (field.type === 'select') {
      input = el('select', { id, class: 'input' });
      for (const option of field.options || []) {
        input.append(el('option', { value: option.value, text: option.label }));
      }
      input.value = field.value ?? (field.options?.[0]?.value ?? '');
    } else if (field.type === 'checkbox') {
      input = el('input', { id, type: 'checkbox' });
      input.checked = Boolean(field.value);
    } else {
      input = el('input', { id, class: 'input', type: field.type || 'text', placeholder: field.placeholder || '' });
      input.value = field.value || '';
    }
    if (field.hint) wrap.append(el('span', { class: 'field__hint', text: field.hint }));
    wrap.append(input);
    body.append(wrap);
    values[field.name] = input;
  }

  const cancel = el('button', { class: 'btn', type: 'button', text: opts.cancelText || 'Отмена' });
  const confirm = el('button', {
    class: 'btn ' + (opts.danger ? 'btn--danger' : 'btn--primary'),
    type: 'button',
    text: opts.confirmText || 'Готово',
  });
  actions.append(cancel, confirm);

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      dialog.close();
      resolve(result);
    };
    cancel.addEventListener('click', () => finish({ confirmed: false, values: {} }));
    confirm.addEventListener('click', () => {
      const out = {};
      for (const [name, input] of Object.entries(values)) {
        out[name] = input.type === 'checkbox' ? input.checked : input.value;
      }
      finish({ confirmed: true, values: out });
    });
    dialog.oncancel = (event) => {
      event.preventDefault();
      finish({ confirmed: false, values: {} });
    };
    dialog.showModal();
    const first = body.querySelector('input, textarea, select');
    if (first) setTimeout(() => first.focus(), 30);
    else confirm.focus();
  });
}

/* --------------------------------- файлы -------------------------------- */

export function downloadJSON(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(filename, blob);
}

export function downloadText(filename, text) {
  downloadBlob(filename, new Blob([text], { type: 'text/plain;charset=utf-8' }));
}

function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 300);
}

export async function readJSONFile(file) {
  const text = await file.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Файл не является корректным JSON');
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = el('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  }
}

/** Выбрать файл через скрытый input. */
export function pickFile(accept = '.json,application/json') {
  return new Promise((resolve) => {
    const input = el('input', { type: 'file', accept, style: { display: 'none' } });
    document.body.append(input);
    input.addEventListener('change', () => {
      const file = input.files && input.files[0];
      input.remove();
      resolve(file || null);
    });
    input.click();
  });
}
