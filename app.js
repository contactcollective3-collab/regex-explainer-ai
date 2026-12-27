const TIMEOUT_MS = 1000;
const MAX_TEXT = 100000;
const MAX_LISTED = 100;

const $ = (id) => document.getElementById(id);
const patternInput = $('pattern');
const testInput = $('test');
const flagBoxes = [...document.querySelectorAll('.flags input')];

let workerUrl;
let worker = null;
let busy = false;
let timer;
let debounce;
let requestId = 0;
let risks = [];

const getFlags = () => flagBoxes.filter((b) => b.checked).map((b) => b.value).join('');

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text; // textContent keeps HTML harmless
  if (className) node.className = className;
  return node;
}

function showWarnings(timedOut) {
  const box = $('warnings');
  const items = risks.map((r) => el('div', r, 'warn-amber'));
  if (timedOut) {
    items.push(el('div', 'Matching took over 1 second and was stopped. This pattern is probably backtracking heavily on this text.', 'warn-red'));
  }
  box.className = items.length ? '' : 'empty';
  box.replaceChildren(...(items.length ? items : [el('div', 'No warnings.')]));
}

// JavaScript doesn't report where a pattern broke, so scan for it.
function errorPosition(pattern, reason) {
  const open = [];
  let classStart = -1;
  let strayClose = -1;
  let badRepeat = -1;
  let last = 'start'; // what came before: 'start', 'atom' or 'quantifier'
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      if (i === pattern.length - 1) return i;
      i++;
      last = 'atom';
    } else if (classStart >= 0) {
      if (c === ']') {
        classStart = -1;
        last = 'atom';
      }
    } else if (c === '[') classStart = i;
    else if (c === '(') {
      open.push(i);
      if (pattern[i + 1] === '?') i++;
      last = 'start';
    } else if (c === ')') {
      if (open.length) open.pop();
      else if (strayClose < 0) strayClose = i;
      last = 'atom';
    } else if (c === '|' || c === '^') last = 'start';
    else if ('*+?'.includes(c)) {
      const lazy = c === '?' && last === 'quantifier';
      if (last !== 'atom' && !lazy && badRepeat < 0) badRepeat = i;
      last = lazy ? 'start' : 'quantifier';
    } else last = 'atom';
  }
  if (/unterminated group/i.test(reason)) return open.length ? open[open.length - 1] : -1;
  if (/unterminated character class/i.test(reason)) return classStart;
  if (/unmatched '\)'/i.test(reason)) return strayClose;
  if (/nothing to repeat/i.test(reason)) return badRepeat;
  return -1;
}

function showError(pattern, message) {
  const reason = message.split(': ').pop();
  const pos = errorPosition(pattern, reason);
  let out = 'Invalid pattern: ' + reason;
  if (pos >= 0) {
    const column = Array.from(pattern.slice(0, pos)).length;
    out += '\n' + pattern + '\n' + ' '.repeat(column) + '^';
  }
  $('error').textContent = out;
}

// Don't cut an emoji in half when highlighting.
function insidePair(text, i) {
  return i > 0 && text.codePointAt(i - 1) > 0xffff;
}

function highlight(text, matches) {
  const parts = [];
  let last = 0;
  for (const m of matches) {
    let start = insidePair(text, m.index) ? m.index - 1 : m.index;
    let end = insidePair(text, m.end) ? m.end + 1 : m.end;
    start = Math.max(start, last);
    end = Math.max(end, start);
    parts.push(text.slice(last, start));
    parts.push(el('mark', text.slice(start, end), m.index === m.end ? 'zero' : ''));
    last = end;
  }
  parts.push(text.slice(last) + '\n\u200b');
  $('backdrop').replaceChildren(...parts);
  $('backdrop').scrollTop = testInput.scrollTop;
}

function listMatches(matches) {
  const box = $('matches');
  box.className = matches.length ? '' : 'empty';
  if (!matches.length) {
    box.textContent = 'No matches yet.';
    return;
  }
  const show = (v) => (v === undefined ? '(did not take part)' : JSON.stringify(v));
  const items = matches.slice(0, MAX_LISTED).map((m, i) => {
    const item = el('div');
    item.append(el('div', `Match ${i + 1}: ${show(m.text)} at index ${m.index} to ${m.end}`));
    m.groups.forEach((g, n) => item.append(el('div', `\u00a0\u00a0Group ${n + 1}: ${show(g)}`, 'empty')));
    for (const [name, value] of Object.entries(m.named)) {
      item.append(el('div', `\u00a0\u00a0<${name}>: ${show(value)}`, 'empty'));
    }
    return item;
  });
  if (matches.length > MAX_LISTED) items.push(el('div', `Showing the first ${MAX_LISTED}.`, 'empty'));
  box.replaceChildren(...items);
}

function clearResults(status) {
  highlight(testInput.value, []);
  listMatches([]);
  $('status').textContent = status;
}

function stopWorker() {
  clearTimeout(timer);
  if (worker) worker.terminate();
  worker = null;
  busy = false;
}

function run() {
  const pattern = patternInput.value;
  const flags = getFlags();
  const text = testInput.value;
  const id = ++requestId;

  if (busy) stopWorker();
  $('error').textContent = '';
  $('aiBtn').disabled = true;
  risks = window.analyzeRegex ? window.analyzeRegex(pattern, flags).risks : [];
  showWarnings(false);

  if (!pattern) return clearResults('Enter a pattern to start matching.');
  try {
    new RegExp(pattern, flags); // compiling is safe; only matching can hang
  } catch (err) {
    showError(pattern, err.message);
    return clearResults('');
  }
  $('aiBtn').disabled = false;
  if (text.length > MAX_TEXT) return clearResults(`Test string is too long (limit ${MAX_TEXT} characters).`);
  if (!workerUrl) return clearResults('Loading...');

  if (!worker) worker = new Worker(workerUrl);
  worker.onmessage = ({ data }) => {
    if (data.id !== requestId) return;
    clearTimeout(timer);
    busy = false;
    if (data.error) return showError(pattern, data.error);
    highlight(text, data.matches);
    listMatches(data.matches);
    const count = data.matches.length;
    $('status').textContent = data.truncated
      ? `Stopped at ${count} matches.`
      : `${count} ${count === 1 ? 'match' : 'matches'}`;
  };
  busy = true;
  timer = setTimeout(() => {
    stopWorker();
    clearResults('Stopped after 1 second.');
    showWarnings(true);
  }, TIMEOUT_MS);
  worker.postMessage({ id, pattern, flags, text });
}

function schedule() {
  requestId++; // ignore results for old input
  highlight(testInput.value, []);
  clearTimeout(debounce);
  debounce = setTimeout(run, 150);
}

patternInput.addEventListener('input', schedule);
testInput.addEventListener('input', schedule);
flagBoxes.forEach((box) => box.addEventListener('change', schedule));
testInput.addEventListener('scroll', () => {
  $('backdrop').scrollTop = testInput.scrollTop;
});

$('aiBtn').addEventListener('click', async () => {
  const button = $('aiBtn');
  button.disabled = true;
  $('aiOut').textContent = 'Asking the AI...';
  try {
    const res = await fetch('/api/explain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ regex: patternInput.value, flags: getFlags() })
    });
    const data = await res.json();
    $('aiOut').textContent = data.explanation || data.error || 'No answer received.';
  } catch {
    $('aiOut').textContent = 'Request failed. Try again.';
  }
  button.disabled = false;
});

// Load the worker code once, so restarting it doesn't count against the timeout.
fetch('worker.js')
  .then((res) => {
    if (!res.ok) throw new Error();
    return res.text();
  })
  .then((code) => {
    workerUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    run();
  })
  .catch(() => {
    $('status').textContent = 'Could not load worker.js. Open the deployed site, not the local file.';
  });