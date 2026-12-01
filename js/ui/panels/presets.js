/**
 * Панель «Пресеты»: список, создание, переименование, импорт/экспорт.
 */
import { $, el, clear, toast, openModal, downloadJSON, pickFile, readJSONFile } from '../dom.js';
import { state, bumpPresets } from '../state.js';
import {
  deserializePreset,
  exportBundle,
  parseImportFile,
  presetSummary,
  serializePreset,
  estimatePresetBytes,
} from '../../core/preset.js';
import { TRAINABLE_KEYS } from '../../core/layouts.js';
import { formatBytes, formatRelative } from '../util.js';

export class PresetsPanel {
  constructor(ctx) {
    this.ctx = ctx;
    this._importing = false;
  }

  mount() {
    $('#presets-new').addEventListener('click', () => this.ctx.actions.createPresetDialog());
    $('#presets-export-all').addEventListener('click', () => this.exportAll());
    $('#presets-import').addEventListener('click', () => this.importDialog());
    $('#presets-grid').addEventListener('click', (event) => this.onGridClick(event));
    const zone = $('#import-zone');
    zone.addEventListener('click', () => this.importDialog());
    zone.addEventListener('dragover', (event) => {
      event.preventDefault();
      zone.classList.add('is-over');
    });
    zone.addEventListener('dragleave', () => zone.classList.remove('is-over'));
    zone.addEventListener('drop', async (event) => {
      event.preventDefault();
      zone.classList.remove('is-over');
      const file = event.dataTransfer?.files?.[0];
      if (file) await this.importFile(file);
    });
    this.ctx.on('presets', () => this.renderAll());
    this.ctx.on('activePreset', () => this.renderAll());
    this.renderAll();
    this.renderStorage();
  }

  activate() {
    this.renderAll();
    this.renderStorage();
  }

  renderAll() {
    this.renderActiveBanner();
    this.renderGrid();
    this.renderStorage();
  }

  renderActiveBanner() {
    const host = $('#presets-active');
    if (!host) return;
    clear(host);
    const active = state.presets.find((p) => p.id === state.activePresetId);
    if (!active) {
      host.append(el('span', { class: 'muted', text: 'Активный пресет не выбран. Без него доступен только универсальный режим.' }));
      return;
    }
    const summary = presetSummary(active);
    host.append(
      el('span', { class: 'dot dot--ok' }),
      el('span', { text: 'Активен: ' }),
      el('strong', { text: active.name }),
      el('span', { class: 'pill pill--ghost', text: `${summary.trained} кл. · ${summary.total} сэмплов` }),
    );
  }

  renderGrid() {
    const host = $('#presets-grid');
    clear(host);
    if (!state.presets.length) {
      host.append(
        el('div', { class: 'empty-state' }, [
          el('strong', { text: 'Пресетов пока нет' }),
          el('p', { text: 'Создайте пресет для своей клавиатуры или импортируйте файл .json, полученный от другого пользователя.' }),
          el('button', { class: 'btn btn--primary', type: 'button', onclick: () => this.ctx.actions.createPresetDialog() }, [
            'Новый пресет',
          ]),
        ]),
      );
      return;
    }
    for (const preset of state.presets) {
      host.append(this.renderCard(preset));
    }
  }

  renderCard(preset) {
    const summary = presetSummary(preset);
    const active = preset.id === state.activePresetId;
    const synthetic = Boolean(preset.device?.synthetic);
    const card = el('article', { class: 'preset-card' + (active ? ' is-active' : '') });
    card.append(
      el('div', { class: 'preset-card__head' }, [
        el('div', { class: 'preset-card__title' }, [
          el('h3', { text: preset.name }),
          el('span', { class: 'preset-card__sub', text: `${preset.device?.label || 'Микрофон'} · ${preset.layout === 'ru' ? 'РУ' : 'EN'}` }),
        ]),
        active ? el('span', { class: 'pill pill--accent', text: 'активен' }) : synthetic ? el('span', { class: 'pill pill--ghost', text: 'демо' }) : null,
      ]),
      el('div', { class: 'preset-card__stats' }, [
        this.metric('клавиш', `${summary.trained}/${TRAINABLE_KEYS.length}`),
        this.metric('сэмплов', String(summary.total)),
        this.metric('LOO', summary.loo == null ? '—' : `${summary.loo}%`),
        this.metric('размер', formatBytes(estimatePresetBytes(preset))),
      ]),
      this.progress(summary.coverage),
      el('div', { class: 'preset-card__foot' }, [
        el('span', { class: 'muted small', text: `обновлён ${formatRelative(preset.updatedAt)}` }),
        el('div', { class: 'preset-card__actions' }, [
          active
            ? null
            : el('button', {
                class: 'btn btn--sm btn--primary',
                type: 'button',
                dataset: { action: 'activate', id: preset.id },
                text: 'Сделать активным',
              }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { action: 'rename', id: preset.id },
            text: 'Имя',
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { action: 'duplicate', id: preset.id },
            text: 'Копия',
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            type: 'button',
            dataset: { action: 'export', id: preset.id },
            text: 'Экспорт',
          }),
          el('button', {
            class: 'btn btn--sm btn--ghost btn--danger-ghost',
            type: 'button',
            dataset: { action: 'delete', id: preset.id },
            text: 'Удалить',
          }),
        ]),
      ]),
    );
    return card;
  }

  metric(label, value) {
    return el('div', { class: 'preset-metric' }, [
      el('span', { text: label }),
      el('strong', { text: value }),
    ]);
  }

  progress(percent) {
    return el('div', { class: 'preset-progress' }, [
      el('div', { class: 'progress' }, [el('i', { style: { width: `${percent}%` } })]),
      el('span', { class: 'muted small', text: `${percent}% покрытия` }),
    ]);
  }

  async onGridClick(event) {
    const btn = event.target.closest('[data-action]');
    if (!btn) return;
    const id = btn.dataset.id;
    const preset = state.presets.find((p) => p.id === id);
    if (!preset) return;
    switch (btn.dataset.action) {
      case 'activate':
        this.ctx.actions.setActivePreset(id);
        toast(`Активный пресет: ${preset.name}`, { type: 'ok' });
        break;
      case 'rename':
        await this.renamePreset(preset);
        break;
      case 'duplicate':
        await this.duplicatePreset(preset);
        break;
      case 'export':
        this.exportPreset(preset);
        break;
      case 'delete':
        await this.deletePreset(preset);
        break;
      default:
        break;
    }
  }

  async renamePreset(preset) {
    const res = await openModal({
      title: 'Переименовать пресет',
      fields: [{ name: 'name', label: 'Название', value: preset.name, placeholder: 'Например: Logitech MX Keys' }],
      confirmText: 'Сохранить',
    });
    if (!res.confirmed) return;
    const name = String(res.values.name || '').trim();
    if (!name) {
      toast('Название не может быть пустым', { type: 'warn' });
      return;
    }
    preset.name = name.slice(0, 80);
    preset.updatedAt = new Date().toISOString();
    this.ctx.actions.presetChanged(preset, { immediate: true });
    toast('Имя обновлено');
  }

  async duplicatePreset(preset) {
    try {
      const copy = deserializePreset(serializePreset(preset), { keepId: false });
      copy.name = `${preset.name} (копия)`.slice(0, 80);
      copy.updatedAt = new Date().toISOString();
      this.ctx.actions.addPreset(copy);
      toast('Создана копия пресета', { type: 'ok' });
    } catch (err) {
      toast('Не удалось скопировать: ' + err.message, { type: 'error' });
    }
  }

  async deletePreset(preset) {
    const res = await openModal({
      title: 'Удалить пресет?',
      message: `«${preset.name}» и все его образцы будут удалены с этого компьютера. Действие нельзя отменить.`,
      confirmText: 'Удалить',
      danger: true,
    });
    if (!res.confirmed) return;
    this.ctx.actions.deletePreset(preset.id);
    toast('Пресет удалён');
  }

  exportPreset(preset) {
    const safe = preset.name.replace(/[^\p{L}\p{N}._-]+/gu, '_').slice(0, 40) || 'preset';
    downloadJSON(`otzvuk_${safe}.json`, serializePreset(preset));
    toast('Файл пресета сохранён');
  }

  exportAll() {
    if (!state.presets.length) {
      toast('Нет пресетов для экспорта', { type: 'warn' });
      return;
    }
    downloadJSON(`otzvuk_все-пресеты_${new Date().toISOString().slice(0, 10)}.json`, exportBundle(state.presets));
    toast(`Экспортировано пресетов: ${state.presets.length}`, { type: 'ok' });
  }

  async importDialog() {
    const file = await pickFile();
    if (file) await this.importFile(file);
  }

  async importFile(file) {
    if (this._importing) return;
    this._importing = true;
    try {
      const raw = await readJSONFile(file);
      const { presets, warnings } = parseImportFile(raw);
      for (const preset of presets) this.ctx.actions.addPreset(preset, { silent: true });
      if (!state.activePresetId && presets.length) {
        this.ctx.actions.setActivePreset(presets[0].id, { silent: true });
      }
      bumpPresets();
      toast(
        `Импортировано: ${presets.length} пресет(ов)${warnings.length ? ' · предупреждений: ' + warnings.length : ''}`,
        { type: 'ok' },
      );
      if (warnings.length) console.warn('Предупреждения импорта:', warnings);
      this.ctx.actions.setTab('presets');
    } catch (err) {
      toast('Импорт не удался: ' + err.message, { type: 'error' });
    } finally {
      this._importing = false;
    }
  }

  async renderStorage() {
    const host = $('#presets-storage');
    if (!host) return;
    const total = state.presets.reduce((acc, p) => acc + estimatePresetBytes(p), 0);
    host.textContent = `Пресетов: ${state.presets.length} · примерно ${formatBytes(total)} · хранится локально в браузере`;
  }
}
