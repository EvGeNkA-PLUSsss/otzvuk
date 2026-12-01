/**
 * Физическая раскладка ANSI 60% и преобразование кодов клавиш в символы.
 * Раскладка (RU/EN) влияет только на подписи и вывод текста: распознаём мы
 * физическую клавишу по event.code, поэтому пресет не зависит от языка ввода.
 */

/** @typedef {{code:string, en:string, ru:string, enShift?:string, ruShift?:string, w?:number, label?:string, modifier?:boolean, trainable?:boolean, gap?:number}} KeyDef */

/** @type {KeyDef[][]} */
export const ROWS = [
  [
    { code: 'Backquote', en: '`', ru: 'ё', enShift: '~', ruShift: 'Ё' },
    { code: 'Digit1', en: '1', ru: '1', enShift: '!', ruShift: '!' },
    { code: 'Digit2', en: '2', ru: '2', enShift: '@', ruShift: '"' },
    { code: 'Digit3', en: '3', ru: '3', enShift: '#', ruShift: '№' },
    { code: 'Digit4', en: '4', ru: '4', enShift: '$', ruShift: ';' },
    { code: 'Digit5', en: '5', ru: '5', enShift: '%' },
    { code: 'Digit6', en: '6', ru: '6', enShift: '^', ruShift: ':' },
    { code: 'Digit7', en: '7', ru: '7', enShift: '&', ruShift: '?' },
    { code: 'Digit8', en: '8', ru: '8', enShift: '*', ruShift: '*' },
    { code: 'Digit9', en: '9', ru: '9', enShift: '(', ruShift: '(' },
    { code: 'Digit0', en: '0', ru: '0', enShift: ')', ruShift: ')' },
    { code: 'Minus', en: '-', ru: '-', enShift: '_', ruShift: '_' },
    { code: 'Equal', en: '=', ru: '=', enShift: '+', ruShift: '+' },
    { code: 'Backspace', en: 'Backspace', ru: 'Backspace', label: '⌫', w: 2, trainable: true, special: true },
  ],
  [
    { code: 'Tab', en: 'Tab', ru: 'Tab', label: '⇥', w: 1.5, modifier: true },
    { code: 'KeyQ', en: 'q', ru: 'й' },
    { code: 'KeyW', en: 'w', ru: 'ц' },
    { code: 'KeyE', en: 'e', ru: 'у' },
    { code: 'KeyR', en: 'r', ru: 'к' },
    { code: 'KeyT', en: 't', ru: 'е' },
    { code: 'KeyY', en: 'y', ru: 'н' },
    { code: 'KeyU', en: 'u', ru: 'г' },
    { code: 'KeyI', en: 'i', ru: 'ш' },
    { code: 'KeyO', en: 'o', ru: 'щ' },
    { code: 'KeyP', en: 'p', ru: 'з' },
    { code: 'BracketLeft', en: '[', ru: 'х', enShift: '{', ruShift: 'Х' },
    { code: 'BracketRight', en: ']', ru: 'ъ', enShift: '}', ruShift: 'Ъ' },
    { code: 'Backslash', en: '\\', ru: '\\', enShift: '|', ruShift: '/' , w: 1.5 },
  ],
  [
    { code: 'CapsLock', en: 'Caps', ru: 'Caps', label: '⇪', w: 1.75, modifier: true },
    { code: 'KeyA', en: 'a', ru: 'ф' },
    { code: 'KeyS', en: 's', ru: 'ы' },
    { code: 'KeyD', en: 'd', ru: 'в' },
    { code: 'KeyF', en: 'f', ru: 'а' },
    { code: 'KeyG', en: 'g', ru: 'п' },
    { code: 'KeyH', en: 'h', ru: 'р' },
    { code: 'KeyJ', en: 'j', ru: 'о' },
    { code: 'KeyK', en: 'k', ru: 'л' },
    { code: 'KeyL', en: 'l', ru: 'д' },
    { code: 'Semicolon', en: ';', ru: 'ж', enShift: ':', ruShift: 'Ж' },
    { code: 'Quote', en: "'", ru: 'э', enShift: '"', ruShift: 'Э' },
    { code: 'Enter', en: 'Enter', ru: 'Enter', label: '⏎', w: 2.25, trainable: true, special: true },
  ],
  [
    { code: 'ShiftLeft', en: 'Shift', ru: 'Shift', label: '⇧', w: 2.25, modifier: true },
    { code: 'KeyZ', en: 'z', ru: 'я' },
    { code: 'KeyX', en: 'x', ru: 'ч' },
    { code: 'KeyC', en: 'c', ru: 'с' },
    { code: 'KeyV', en: 'v', ru: 'м' },
    { code: 'KeyB', en: 'b', ru: 'и' },
    { code: 'KeyN', en: 'n', ru: 'т' },
    { code: 'KeyM', en: 'm', ru: 'ь' },
    { code: 'Comma', en: ',', ru: 'б', enShift: '<', ruShift: 'Б' },
    { code: 'Period', en: '.', ru: 'ю', enShift: '>', ruShift: 'Ю' },
    { code: 'Slash', en: '/', ru: '.', enShift: '?', ruShift: ',' },
    { code: 'ShiftRight', en: 'Shift', ru: 'Shift', label: '⇧', w: 2.75, modifier: true },
  ],
  [
    { code: 'ControlLeft', en: 'Ctrl', ru: 'Ctrl', w: 1.25, modifier: true },
    { code: 'MetaLeft', en: 'Win', ru: 'Win', w: 1.25, modifier: true },
    { code: 'AltLeft', en: 'Alt', ru: 'Alt', w: 1.25, modifier: true },
    { code: 'Space', en: 'Space', ru: 'Space', label: ' ', w: 6.25, trainable: true, special: true },
    { code: 'AltRight', en: 'Alt', ru: 'Alt', w: 1.25, modifier: true },
    { code: 'MetaRight', en: 'Win', ru: 'Win', w: 1.25, modifier: true },
    { code: 'ContextMenu', en: 'Menu', ru: 'Menu', w: 1.25, modifier: true },
    { code: 'ControlRight', en: 'Ctrl', ru: 'Ctrl', w: 1.25, modifier: true },
  ],
];

for (const row of ROWS) {
  for (const key of row) {
    if (key.w === undefined) key.w = 1;
    if (key.trainable === undefined) key.trainable = !key.modifier && !['Tab', 'CapsLock'].includes(key.code);
  }
}

/** @type {Map<string, KeyDef>} */
export const KEY_BY_CODE = new Map();
for (const row of ROWS) for (const key of row) KEY_BY_CODE.set(key.code, key);

/** Клавиши, которые имеет смысл обучать и распознавать. */
export const TRAINABLE_KEYS = ROWS.flat().filter((k) => k.trainable);

/** @type {string[]} */
export const TRAINABLE_CODES = TRAINABLE_KEYS.map((k) => k.code);

export const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'Tab',
  'ContextMenu',
]);

/** Читаемая подпись клавиши для интерфейса. */
export function keyLabel(code, layout = 'ru') {
  const key = KEY_BY_CODE.get(code);
  if (!key) return code;
  if (code === 'Space') return 'Пробел';
  if (code === 'Enter') return 'Enter';
  if (code === 'Backspace') return 'Backspace';
  if (key.modifier) return key.label || key.en;
  return layout === 'ru' ? key.ru : key.en;
}

/** Короткая подпись на кейкапе. */
export function keyCap(code, layout = 'ru') {
  const key = KEY_BY_CODE.get(code);
  if (!key) return code;
  if (code === 'Space') return '';
  if (code === 'Backspace') return '⌫';
  if (code === 'Enter') return '⏎';
  if (key.modifier) return key.label || key.en;
  return layout === 'ru' ? key.ru : key.en;
}

/** Символ, который даёт клавиша (для расшифровки текста). */
export function codeToChar(code, layout = 'ru', shift = false) {
  if (code === 'Space') return ' ';
  if (code === 'Enter') return '\n';
  if (code === 'Tab') return '\t';
  if (code === 'Backspace') return '\b';
  const key = KEY_BY_CODE.get(code);
  if (!key) return null;
  const base = layout === 'ru' ? key.ru : key.en;
  const shifted = layout === 'ru' ? key.ruShift ?? key.ru : key.enShift ?? key.en;
  const out = shift ? shifted : base;
  if (typeof out !== 'string' || out.length === 0) return null;
  if (out.length === 1 && out.toLowerCase() !== out.toUpperCase()) {
    return shift ? out.toUpperCase() : out.toLowerCase();
  }
  return out;
}

const CHAR_CODES = { ru: new Map(), en: new Map() };
for (const layout of ['ru', 'en']) {
  for (const key of TRAINABLE_KEYS) {
    const base = codeToChar(key.code, layout, false);
    const shifted = codeToChar(key.code, layout, true);
    if (base && base.length === 1 && !CHAR_CODES[layout].has(base)) CHAR_CODES[layout].set(base, key.code);
    if (shifted && shifted.length === 1 && !CHAR_CODES[layout].has(shifted)) CHAR_CODES[layout].set(shifted, key.code);
  }
}

export function charToCode(char, layout = 'ru') {
  if (!char) return null;
  const primary = CHAR_CODES[layout] || CHAR_CODES.ru;
  const other = layout === 'ru' ? CHAR_CODES.en : CHAR_CODES.ru;
  return (
    primary.get(char) ||
    primary.get(char.toLowerCase()) ||
    other.get(char) ||
    other.get(char.toLowerCase()) ||
    null
  );
}

export function charToCodeShift(char, layout = 'ru') {
  return CHAR_CODES[layout].get(char) || null;
}

export const PHRASES = {
  ru: {
    letters:
      'съешь же ещё этих мягких французских булок, да выпей чаю. шумный ветер гнал листву по мокрому асфальту, а я всё печатал и печатал',
    symbols: 'раз два три четыре пять: 1 2 3 4 5 6 7 8 9 0, точка. запятая, тире - и дефис? да!',
  },
  en: {
    letters: 'the quick brown fox jumps over the lazy dog while a quiet keyboard clicks in the dark room',
    symbols: 'one two three four five: 1 2 3 4 5 6 7 8 9 0, comma. period, dash - and more! yes?',
  },
};

/** Фразы для «обучения по тексту» — покрывают все буквы и часть знаков. */
export function trainingPhrases(layout = 'ru') {
  const lang = PHRASES[layout] ? layout : 'en';
  return [
    { id: 'letters', title: 'Все буквы', text: PHRASES[lang].letters },
    { id: 'symbols', title: 'Цифры и знаки', text: PHRASES[lang].symbols },
  ];
}

/** Текст → последовательность физических кодов клавиш. */
export function textToCodes(text, layout = 'ru') {
  const codes = [];
  const unknown = [];
  for (const ch of text) {
    if (ch === ' ' || ch === '\n' || ch === '\t') {
      codes.push(ch === ' ' ? 'Space' : ch === '\n' ? 'Enter' : 'Tab');
      continue;
    }
    const code = charToCode(ch, layout);
    if (code) codes.push(code);
    else unknown.push(ch);
  }
  return { codes, unknown };
}
