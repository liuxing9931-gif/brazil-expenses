'use strict';

const $ = id => document.getElementById(id);
const currencies = { BRL: '雷亚尔', CNY: '人民币', HKD: '港币', USD: '美元' };
const payments = ['信用卡', '汇丰借记卡', '微信支付', 'PIX支付'];
const parts = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' });
const number = new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const encoder = new TextEncoder();
const editor = $('editor');
const photoViewer = $('photo-viewer');
let photoIndex = 0;
let database, channel, editing, files = [], records = [], previews = [];
let lastDate = '';
let loading = 0;

function node(tag, value, style) {
  const el = document.createElement(tag);
  if (value !== undefined) el.textContent = value;
  if (style) el.className = style;
  return el;
}
function options(id, choices) {
  for (const [value, label] of choices) $(id).add(new Option(label, value));
}
function today() { return parts.format(new Date()); }
function iso(date) { return date.toISOString().slice(0, 10); }
function bounds(kind, day = today()) {
  const date = new Date(day + 'T00:00:00Z');
  if (kind === 'week') {
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7);
    const start = iso(date);
    date.setUTCDate(date.getUTCDate() + 6);
    return [start, iso(date)];
  }
  date.setUTCMonth(date.getUTCMonth() + 1, 0);
  return [day.slice(0, 7) + '-01', iso(date)];
}
function format(cents) { return number.format(cents / 100); }
function amountCents(value) {
  const match = /^(\d{1,10})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  return match ? Number(match[1]) * 100 + Number((match[2] || '').padEnd(2, '0')) : 0;
}
function inRange(entry, first, last) { return entry.date >= first && entry.date <= last; }
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && iso(date) === value;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('brazil-reimbursement', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('expenses', { keyPath: 'id' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭账本的其他标签页后刷新。'));
  });
}
function store(mode, action) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction('expenses', mode);
    const request = action(transaction.objectStore('expenses'));
    transaction.oncomplete = () => resolve(request?.result);
    transaction.onabort = () => reject(transaction.error || new Error('存储操作已取消。'));
  });
}
async function refresh() {
  const request = ++loading;
  const items = await store('readonly', table => table.getAll());
  if (request !== loading) return;
  records = items.sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
  drawHistory();
  drawStats();
}
async function changed(message) {
  channel?.postMessage('changed');
  $('status').textContent = message;
  await refresh();
}
function report(error) { $('status').textContent = error.message || '操作失败，请重试。'; }
function run(button, action, status = $('status')) {
  return async event => {
    event?.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    try { await action(); }
    catch (error) {
      status.textContent = error.name === 'QuotaExceededError' ? '浏览器存储空间不足。请备份账本后腾出空间，再重试。' : error.message;
    } finally { button.disabled = false; }
  };
}
function nextDay(day, count = 1) {
  const date = new Date(day + 'T00:00:00Z');
  date.setUTCDate(date.getUTCDate() + count);
  return iso(date);
}
function shortDate(day) { return day.slice(5).replace('-', '/'); }
function chartBuckets(kind, first, last) {
  const buckets = [];
  for (let from = first; from <= last;) {
    const weekEnd = kind === 'week' ? from : bounds('week', from)[1];
    const to = weekEnd > last ? last : weekEnd;
    const label = kind === 'week'
      ? ['周一', '周二', '周三', '周四', '周五', '周六', '周日'][buckets.length]
      : shortDate(from);
    buckets.push({ from, to, label, cents: 0 });
    from = nextDay(to);
  }
  return buckets;
}
function drawChart(kind, currency, day) {
  const [first, last] = bounds(kind, day);
  const buckets = chartBuckets(kind, first, last);
  for (const entry of records) {
    if (entry.currency !== currency || !inRange(entry, first, last)) continue;
    const bucket = buckets.find(({ from, to }) => inRange(entry, from, to));
    bucket.cents += entry.cents;
  }

  const total = buckets.reduce((sum, bucket) => sum + bucket.cents, 0);
  $(kind + '-total').replaceChildren(node('small', currency), document.createTextNode(format(total)));
  $(kind + '-range').textContent = first + ' 至 ' + last;
  const max = Math.max(1, ...buckets.map(bucket => bucket.cents));
  const list = node('ul', undefined, 'plot');
  list.style.setProperty('--columns', buckets.length);
  const detail = node('p', total ? '' : '此期间暂无该币种支出。', 'plot-detail');
  detail.setAttribute('role', 'status');
  for (const { from, to, label, cents } of buckets) {
    const range = from === to ? shortDate(from) : shortDate(from) + '–' + shortDate(to);
    const summary = range + ' · ' + currency + ' ' + format(cents);
    const item = node('li');
    const button = node('button');
    button.type = 'button';
    button.setAttribute('aria-label', summary);
    button.setAttribute('aria-pressed', 'false');
    const column = node('span', undefined, cents ? 'column' : 'column zero');
    column.style.setProperty('--height', Math.max(3, Math.round(88 * cents / max)) + 'px');
    button.append(column, node('span', label, 'tick'));
    button.onclick = () => {
      list.querySelector('[aria-pressed="true"]')?.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-pressed', 'true');
      detail.textContent = summary;
    };
    item.append(button);
    list.append(item);
  }
  $(kind + '-chart').replaceChildren(list, detail);
}
function drawStats() {
  const currency = $('chart-currency').value;
  const day = today();
  drawChart('week', currency, day);
  drawChart('month', currency, day);
}
function drawHistory() {
  $('count').textContent = records.length + ' 笔';
  const groups = [];
  let day = '';
  for (const entry of records) {
    if (day !== entry.date) {
      day = entry.date;
      const group = node('section', undefined, 'day');
      group.append(node('h3', day));
      groups.push(group);
    }
    const row = node('div', undefined, 'entry');
    const summary = node('div');
    summary.append(node('span', entry.description), node('br'), node('small', entry.payment + ' · ' + entry.files.length + ' 张凭据'));
    const actions = node('div', undefined, 'actions row');
    const edit = node('button', '查看 / 编辑');
    edit.onclick = () => openEditor(entry);
    actions.append(edit);
    row.append(summary, node('strong', entry.currency + ' ' + format(entry.cents)), actions);
    groups.at(-1).append(row);
  }
  $('entries').replaceChildren(...(groups.length ? groups : [node('p', '还没有记录。点“记一笔”录入支出。', 'empty')]));
}

function openEditor(entry) {
  editing = entry?.id;
  files = entry ? [...entry.files] : [];
  $('entry-form').reset();
  $('editor-title').textContent = entry ? '编辑记录' : '记一笔';
  $('date').value = entry?.date || today();
  $('amount').value = entry ? (entry.cents / 100).toFixed(2) : '';
  $('description').value = entry?.description || '';
  $('currency').value = entry?.currency || 'BRL';
  $('payment').value = entry?.payment || '信用卡';
  $('remove').hidden = !entry;
  $('form-status').textContent = '';
  drawFiles();
  editor.showModal();
}
function releasePreviews() {
  previews.forEach(url => URL.revokeObjectURL(url));
  previews = [];
}
function showPhoto(index) {
  const file = files[index];
  if (!file) return;
  photoIndex = index;
  const image = $('photo-image');
  $('photo-title').textContent = '凭据 ' + (index + 1) + ' / ' + files.length;
  $('photo-name').textContent = file.name;
  $('photo-error').hidden = true;
  image.hidden = false;
  image.alt = file.name;
  image.src = previews[index];
  $('photo-prev').disabled = index === 0;
  $('photo-next').disabled = index === files.length - 1;
  if (!photoViewer.open) photoViewer.showModal();
}

function drawFiles() {
  releasePreviews();
  $('file-count').textContent = files.length + ' 张';
  $('camera').textContent = files.length ? '再拍一张' : '拍照添加';
  $('files').replaceChildren(...files.map((file, index) => {
    const row = node('div', undefined, 'file-row');
    const url = URL.createObjectURL(file.blob);
    previews.push(url);
    const thumbnail = node('button', undefined, 'thumbnail');
    thumbnail.type = 'button';
    thumbnail.setAttribute('aria-label', '查看 ' + file.name);
    thumbnail.onclick = () => showPhoto(index);
    const photo = node('img');
    photo.src = url;
    photo.alt = '';
    photo.onerror = () => { thumbnail.textContent = '图片'; };
    thumbnail.append(photo);

    const info = node('div', undefined, 'file-info');
    info.append(node('span', file.name));
    const actions = node('div', undefined, 'file-actions');
    for (const [label, action] of [
      ['查看', () => showPhoto(index)],
      ['下载', () => download(file.blob, file.name)],
      ['移除', () => {
        files.splice(index, 1);
        drawFiles();
        $('camera').focus();
      }]
    ]) {
      const button = node('button', label);
      button.type = 'button';
      button.setAttribute('aria-label', label + ' ' + file.name);
      button.onclick = action;
      actions.append(button);
    }
    info.append(actions);
    row.append(thumbnail, info);
    return row;
  }));
}
function attach(input) {
  for (const file of input.files) {
    if (file.size && ((file.type.startsWith('image/') && file.type !== 'image/svg+xml') || /\.(heic|heif)$/i.test(file.name))) {
      files.push({ name: file.name, blob: file });
    } else {
      $('form-status').textContent = '请选择非空的图片文件。';
    }
  }
  input.value = '';
  drawFiles();
}
async function save() {
  const cents = amountCents($('amount').value);
  const description = $('description').value.trim();
  if (!cents || !description || !validDate($('date').value)) throw new Error('请填写有效日期、正数金额和支出明细。金额最多两位小数。');
  const previous = records.find(entry => entry.id === editing);
  const entry = {
    id: editing || (globalThis.crypto?.randomUUID?.() || Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')),
    created: previous?.created || Date.now(),
    date: $('date').value, cents, description,
    currency: $('currency').value, payment: $('payment').value, files: [...files]
  };
  await store('readwrite', table => table.put(entry));
  editor.close();
  await changed('已保存记录。');
}
async function remove() {
  if (!confirm('确定删除这笔支出及其凭据？')) return;
  await store('readwrite', table => table.delete(editing));
  editor.close();
  await changed('已删除记录。');
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = node('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
async function backup() {
  const entries = [];
  for (const entry of records) {
    const attachments = [];
    for (const file of entry.files) attachments.push({ name: file.name, type: file.blob.type, data: await base64(file.blob) });
    entries.push({ ...entry, files: attachments });
  }
  download(new Blob([JSON.stringify({ version: 1, entries })], { type: 'application/json' }), '报销账本备份-' + today() + '.json');
}
function decodeEntry(entry) {
  if (!entry || typeof entry.id !== 'string' || !entry.id || !validDate(entry.date) ||
      !Number.isSafeInteger(entry.cents) || entry.cents <= 0 || entry.cents > 999999999999 ||
      !Number.isFinite(entry.created) || typeof entry.description !== 'string' || !entry.description.trim() ||
      !Object.hasOwn(currencies, entry.currency) || !payments.includes(entry.payment) || !Array.isArray(entry.files)) {
    throw new Error('备份里有无效的支出记录。');
  }
  const { id, created, date, cents, currency, payment, description } = entry;
  const attachments = entry.files.map(file => {
    if (!file || typeof file.name !== 'string' || !file.name || typeof file.data !== 'string' || !file.data ||
        typeof file.type !== 'string' || (file.type && (!file.type.startsWith('image/') || file.type === 'image/svg+xml'))) {
      throw new Error('备份里有无效的凭据。');
    }
    const binary = atob(file.data);
    return { name: file.name, blob: new Blob([Uint8Array.from(binary, char => char.charCodeAt(0))], { type: file.type }) };
  });
  return { id, created, date, cents, currency, payment, description, files: attachments };
}
async function restore(file) {
  const payload = JSON.parse(await file.text());
  if (payload?.version !== 1 || !Array.isArray(payload.entries)) throw new Error('请选择此账本导出的 JSON 备份。');
  const imported = payload.entries.map(decodeEntry);
  if (new Set(imported.map(entry => entry.id)).size !== imported.length) throw new Error('备份里有重复的记录编号。');
  if (!confirm('导入 ' + imported.length + ' 笔记录？同编号记录将使用备份中的版本。')) return;
  await store('readwrite', table => { for (const entry of imported) table.put(entry); });
  await changed('已导入 ' + imported.length + ' 笔记录。');
}

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
function zipHeader(size, signature) {
  const view = new DataView(new ArrayBuffer(size));
  view.setUint32(0, signature, true);
  return view;
}
async function zip(members) {
  const chunks = [];
  const directory = [];
  let offset = 0, directorySize = 0;
  if (members.length > 65535) throw new Error('文件数量过多，请缩短导出日期范围。');
  for (const [path, blob] of members) {
    const name = encoder.encode(path);
    if (offset + blob.size + name.length + 30 > 0xffffffff) throw new Error('报销包过大，请缩短导出日期范围。');
    const crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const local = zipHeader(30, 0x04034b50);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x800, true);
    local.setUint16(12, 33, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    chunks.push(local.buffer, name, blob);
    const central = zipHeader(46, 0x02014b50);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x800, true);
    central.setUint16(14, 33, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, blob.size, true);
    central.setUint32(24, blob.size, true);
    central.setUint16(28, name.length, true);
    central.setUint32(42, offset, true);
    directory.push(central.buffer, name);
    directorySize += 46 + name.length;
    offset += 30 + name.length + blob.size;
  }
  if (offset + directorySize + 22 > 0xffffffff) throw new Error('报销包过大，请缩短导出日期范围。');
  const last = zipHeader(22, 0x06054b50);
  last.setUint16(8, members.length, true);
  last.setUint16(10, members.length, true);
  last.setUint32(12, directorySize, true);
  last.setUint32(16, offset, true);
  return new Blob([...chunks, ...directory, last.buffer], { type: 'application/zip' });
}
function csvCell(value) {
  let field = String(value);
  if (/^\s*[=+@-]|^[\t\r\n]/.test(field)) field = "'" + field;
  return '"' + field.replaceAll('"', '""') + '"';
}
function safeName(name) {
  return name.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/[ .]+$/g, '').slice(-120) || '凭据';
}
async function exportReport() {
  const from = $('from').value, to = $('to').value;
  if (!validDate(from) || !validDate(to) || from > to) throw new Error('请选择有效的开始和结束日期。');
  const selected = records.filter(entry => inRange(entry, from, to)).reverse();
  if (!selected.length) throw new Error('这段时间没有支出记录。');
  const rows = [['日期', '金额', '币种', '支出明细', '支付方式', '凭据文件']];
  const members = [];
  for (const [index, entry] of selected.entries()) {
    const paths = entry.files.map((file, fileIndex) => {
      const path = '凭据/' + entry.date + '/' + (index + 1) + '-' + (fileIndex + 1) + '-' + safeName(file.name);
      members.push([path, file.blob]);
      return path;
    });
    rows.push([entry.date, (entry.cents / 100).toFixed(2), entry.currency, entry.description, entry.payment, paths.join('\n')]);
  }
  const csv = '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
  members.unshift(['报销明细.csv', new Blob([csv])]);
  download(await zip(members), '报销-' + from + '_' + to + '.zip');
}

function updateCalendar() {
  const date = today();
  if (date === lastDate) return;
  if (date.slice(0, 7) !== lastDate.slice(0, 7)) {
    const [from, to] = bounds('month', date);
    if (!lastDate || ($('from').value === bounds('month', lastDate)[0] && $('to').value === bounds('month', lastDate)[1])) {
      $('from').value = from;
      $('to').value = to;
    }
  }
  if (editor.open && !editing && $('date').value === lastDate && !$('amount').value && !$('description').value && !files.length) {
    $('date').value = date;
  }
  lastDate = date;
  drawStats();
}
async function start() {
  options('currency', Object.entries(currencies));
  options('chart-currency', Object.entries(currencies));
  options('payment', payments.map(payment => [payment, payment]));
  database = await openDatabase();
  updateCalendar();
  $('add').onclick = () => openEditor();
  $('close').onclick = () => editor.close();
  editor.addEventListener('close', releasePreviews);
  $('photo-close').onclick = () => photoViewer.close();
  $('photo-prev').onclick = () => showPhoto(photoIndex - 1);
  $('photo-next').onclick = () => showPhoto(photoIndex + 1);
  $('photo-download').onclick = () => {
    const file = files[photoIndex];
    if (file) download(file.blob, file.name);
  };
  $('photo-image').onerror = () => {
    $('photo-image').hidden = true;
    $('photo-error').hidden = false;
  };
  photoViewer.addEventListener('close', () => $('photo-image').removeAttribute('src'));
  $('chart-currency').onchange = drawStats;
  for (const choice of ['upload', 'camera']) {
    const input = $(choice + '-input');
    $(choice).onclick = () => input.click();
    input.onchange = () => attach(input);
  }
  $('entry-form').onsubmit = run($('save'), save, $('form-status'));
  $('remove').onclick = run($('remove'), remove, $('form-status'));
  $('export').onclick = run($('export'), exportReport);
  $('backup').onclick = run($('backup'), backup);
  $('restore').onclick = () => $('backup-input').click();
  $('backup-input').onchange = event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) run($('restore'), () => restore(file))();
  };
  if ('BroadcastChannel' in window) {
    channel = new BroadcastChannel('brazil-reimbursement');
    channel.onmessage = () => refresh().catch(report);
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { updateCalendar(); refresh().catch(report); }
  });
  setInterval(updateCalendar, 15000);
  await refresh();
  if (location.protocol === 'https:' || location.hostname === 'localhost') {
    navigator.serviceWorker?.register('./sw.js').catch(error => console.warn('离线缓存注册失败', error));
  }
}
start().catch(report);




