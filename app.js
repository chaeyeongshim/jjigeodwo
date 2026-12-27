'use strict';
/* 찍어둬: 일한 날을 기록하고, 상대의 확인을 받아 두고, 못 받았을 때 한 묶음으로 뽑는 앱.
   모든 기록은 이 기기의 브라우저 저장소(IndexedDB)에만 저장한다. 서버로 보내는 것은 없다. */

// ---------- 도구 ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const num = (v) => Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0;
const won = (n) => Math.round(n || 0).toLocaleString('ko-KR') + '원';
const pad = (n) => String(n).padStart(2, '0');
const ymd = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hm = (iso) => { if (!iso) return ''; const d = new Date(iso); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const toDate = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const kdate = (s) => { if (!s) return ''; const d = toDate(s); return `${d.getMonth() + 1}월 ${d.getDate()}일(${'일월화수목금토'[d.getDay()]})`; };
const kfull = (s) => { if (!s) return ''; const d = toDate(s); return `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`; };
const kstamp = (iso) => (iso ? `${kfull(ymd(new Date(iso)))} ${hm(iso)}` : '');
const daysBetween = (a, b) => Math.round((toDate(b) - toDate(a)) / 86400000);
const addYears = (s, n) => { const d = toDate(s); d.setFullYear(d.getFullYear() + n); return ymd(d); };
const sum = (arr, f) => arr.reduce((t, x) => t + (f(x) || 0), 0);

let toastTimer;
function toast(text) {
  const el = $('#toast');
  el.textContent = text; el.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

// ---------- 저장소 ----------
const dbp = new Promise((res, rej) => {
  const r = indexedDB.open('ilgirok', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('photos'); };
  r.onsuccess = () => res(r.result);
  r.onerror = () => rej(r.error);
});
async function tx(store, mode, fn) {
  const db = await dbp;
  return new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const rq = fn(t.objectStore(store));
    t.oncomplete = () => res(rq ? rq.result : undefined);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  });
}

let S = { me: { name: '', phone: '' }, sites: [], days: [], money: [] };
async function load() {
  const saved = await tx('kv', 'readonly', (s) => s.get('state'));
  if (saved) S = Object.assign(S, saved);
}
async function save() {
  try { await tx('kv', 'readwrite', (s) => s.put(S, 'state')); }
  catch (e) { alert('저장하지 못했습니다. 휴대전화 저장 공간을 확인해 주세요.\n' + e); throw e; }
}

// ---------- 사진 ----------
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.82));
    return blob || file;
  } catch { return file; }
}
async function storePhoto(file) {
  const blob = await shrink(file);
  const id = uid();
  await tx('photos', 'readwrite', (s) => s.put(blob, id));
  return id;
}
function pickPhoto(camera) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'image/*';
    if (camera) input.capture = 'environment';
    input.hidden = true;
    document.body.append(input);
    const done = (v) => { input.remove(); resolve(v); };
    input.onchange = () => done(input.files[0] || null);
    input.addEventListener('cancel', () => done(null));
    input.click();
  });
}
const photoUrls = new Map();
async function hydratePhotos() {
  for (const img of document.querySelectorAll('[data-photo]')) {
    const id = img.dataset.photo;
    if (!photoUrls.has(id)) {
      const blob = await tx('photos', 'readonly', (s) => s.get(id));
      if (blob) photoUrls.set(id, URL.createObjectURL(blob));
    }
    if (photoUrls.has(id)) img.src = photoUrls.get(id);
  }
}
const photoGrid = (items) => (items.length
  ? `<div class="photos">${items.map((p) => `<figure><img data-photo="${esc(p.id)}" alt=""><figcaption>${esc(p.caption || '')}</figcaption></figure>`).join('')}</div>`
  : '');

function getGeo() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    const done = (v) => resolve(v);
    navigator.geolocation.getCurrentPosition(
      (p) => done({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5), acc: Math.round(p.coords.accuracy) }),
      () => done(null),
      { enableHighAccuracy: true, timeout: 8000, maximumAge: 60000 }
    );
  });
}
const geoText = (g) => (g ? `위도 ${g.lat}, 경도 ${g.lng} (오차 약 ${g.acc}m)` : '위치 기록 없음');

// ---------- 계산 ----------
const siteOf = (id) => S.sites.find((s) => s.id === id);
const daysOf = (id) => S.days.filter((d) => d.siteId === id).sort((a, b) => a.date.localeCompare(b.date));
const moneyOf = (id) => S.money.filter((m) => m.siteId === id).sort((a, b) => a.date.localeCompare(b.date));

function calc(site) {
  const days = daysOf(site.id);
  const money = moneyOf(site.id);
  const gongsu = sum(days, (d) => d.gongsu);
  const nights = days.filter((d) => d.night).length;
  const daily = site.payType === 'daily';
  const baseLabor = daily ? gongsu * (site.dailyRate || 0) : (site.lump || 0);
  const nightLabor = nights * (site.nightRate || 0);
  const received = sum(money.filter((m) => m.kind === 'in'), (m) => m.amount);
  const spent = sum(money.filter((m) => m.kind === 'out' && m.cat !== '다른 기술자에게 준 돈'), (m) => m.amount);
  const helpers = sum(money.filter((m) => m.kind === 'out' && m.cat === '다른 기술자에게 준 돈'), (m) => m.amount);
  // 일당제는 대신 낸 자재비·경비를 따로 돌려받고, 총액 약정은 그 안에 포함된 것으로 본다.
  const claim = baseLabor + nightLabor + (daily ? spent : 0);
  const remain = claim - received;
  const last = days.length ? days[days.length - 1].date : null;
  return { days, money, gongsu, nights, daily, baseLabor, nightLabor, received, spent, helpers, claim, remain, last };
}

function overdue(site, c = calc(site)) {
  if (c.remain <= 0 || !c.days.length) return null;
  if (site.payDate && ymd() > site.payDate) return daysBetween(site.payDate, ymd());
  return null;
}

const QUESTIONS = [
  { key: 'dir', q: '작업 내용과 순서는 누가 정합니까?', a: [['boss', '일 준 사람이 시키는 대로'], ['me', '내가 알아서 정함']] },
  { key: 'mat', q: '자재는 누가 댑니까?', a: [['boss', '일 준 사람이 준비'], ['me', '내가 사서 가져감']] },
  { key: 'help', q: '다른 기술자를 데려갑니까?', a: [['none', '혼자 일함'], ['boss', '일 준 사람이 부름'], ['me', '내가 데려가고 내가 돈을 줌']] },
  { key: 'doc', q: '견적서나 세금계산서를 내가 냅니까?', a: [['no', '아니오'], ['yes', '예']] },
];
function verdict(site) {
  const q = site.q || {};
  const against = [];
  if (site.payType === 'lump') against.push('일당이 아니라 공사 전체 금액으로 약정');
  if (q.dir === 'me') against.push('작업 내용과 순서를 직접 정함');
  if (q.mat === 'me') against.push('자재를 직접 부담');
  if (q.help === 'me') against.push('다른 기술자를 직접 데려와 돈을 줌');
  if (q.doc === 'yes') against.push('견적서나 세금계산서를 직접 발행');
  if (against.length === 0) return { level: 'ok', title: '임금으로 볼 가능성이 높은 일', against,
    text: '못 받으면 노동청 임금체불 진정을 먼저 검토할 수 있습니다.' };
  if (against.length <= 2 && site.payType === 'daily') return { level: 'warn', title: '임금과 공사대금이 섞인 일', against,
    text: '인건비와 자재비를 반드시 따로 적으세요. 인건비는 노동청, 나머지는 민사로 나뉠 수 있습니다.' };
  return { level: 'bad', title: '공사대금(도급)으로 볼 가능성이 높은 일', against,
    text: '노동청에서 임금으로 인정받기 어려울 수 있습니다. 금액과 지급일을 문자로 꼭 확인받아 두세요. 못 받으면 지급명령 같은 민사 절차를 검토합니다.' };
}

// ---------- 금액 표시 ----------
// 화면과 문자에는 "30만원"처럼 읽기 쉬운 표기를, 제출용 문서에는 "300,000원" 표기를 쓴다.
function kor(n) {
  n = Math.round(n || 0);
  const sign = n < 0 ? '-' : ''; n = Math.abs(n);
  const man = Math.floor(n / 10000); const rest = n % 10000;
  if (!man) return `${sign}${rest.toLocaleString('ko-KR')}원`;
  return `${sign}${man.toLocaleString('ko-KR')}만${rest ? ' ' + rest.toLocaleString('ko-KR') : ''}원`;
}
const manVal = (v) => Math.round(num(v) * 10000);
const manStr = (n) => (n ? String(n / 10000) : '');
// 화면에는 '공수' 대신 쉬운 말을 쓴다. 신고용 서류에만 '공수'로 적는다.
const gName = (g) => ({ 0.5: '반나절', 1: '하루', 1.5: '하루 반', 2: '이틀치' }[g] || `${g}일치`);
const G_OPTS = [0.5, 1, 1.5, 2];
const answered = (s) => QUESTIONS.every((x) => s.q?.[x.key]);

// ---------- 확인 문자 ----------
const meName = () => S.me.name || '○○○';
// 현장 이름을 따로 정하지 않았으면 문자에는 '이번 작업'이라고만 쓴다.
const siteLabel = (s) => (s.autoName ? '이번' : `${s.name} 현장`);
function msgAgree(site) {
  const pay = site.payType === 'daily'
    ? `일당 ${kor(site.dailyRate)}${site.nightRate ? `, 야간 작업은 하루 ${kor(site.nightRate)} 추가` : ''}`
    : `공사 금액 ${kor(site.lump)}`;
  const when = site.payDate ? `${kdate(site.payDate)}` : (site.payNote || '');
  const settle = when ? `, 정산은 ${when}로 알고 가겠습니다.` : '으로 알고 가겠습니다. 정산은 언제쯤인지도 알려 주세요.';
  const mat = site.q?.mat === 'me' ? '\n자재비는 영수증대로 따로 정산 부탁드립니다.' : '';
  return `${site.boss.name}님, ${meName()}입니다.\n말씀하신 대로 ${pay}${settle}${mat}\n맞는지 답장 한 번만 부탁드립니다. 잘 부탁드립니다.`;
}
function msgDay(site, day) {
  const time = day.inAt && day.outAt ? ` (${hm(day.inAt)}~${hm(day.outAt)})` : '';
  return `${site.boss.name}님, ${meName()}입니다.\n오늘 ${kdate(day.date)} ${site.autoName ? '' : site.name + ' 현장 '}${gName(day.gongsu)} 작업${day.night ? '(야간 포함)' : ''} 마쳤습니다${time}.${day.memo ? `\n작업: ${day.memo}` : ''}\n확인 부탁드립니다.`;
}
function msgUnpaid(site) {
  const c = calc(site);
  const range = c.days.length ? ` ${kdate(c.days[0].date)}~${kdate(c.last)}` : '';
  const lines = [c.daily ? `인건비: ${c.gongsu}일치 × ${kor(site.dailyRate)} = ${kor(c.baseLabor)}` : `공사 금액: ${kor(c.baseLabor)}`];
  if (c.nightLabor) lines.push(`야간: ${c.nights}일 × ${kor(site.nightRate)} = ${kor(c.nightLabor)}`);
  if (c.daily && c.spent) lines.push(`제가 낸 자재비·경비: ${kor(c.spent)}`);
  if (c.received) lines.push(`받은 돈: ${kor(c.received)}`);
  return `${site.boss.name}님, ${meName()}입니다.\n${siteLabel(site)} 작업${range} 정산 내역입니다.\n${lines.join('\n')}\n남은 금액: ${kor(c.remain)}\n언제 정산 가능하신지 답장 부탁드립니다.`;
}
const MSG = {
  agree: { label: '돈 약속 확인', title: (s) => `${s.boss.name}님께\n이렇게 확인받을게요`, make: msgAgree },
  day: { label: '당일 작업 확인', title: (s) => `${s.boss.name}님께\n오늘 일한 걸 알릴게요`, make: msgDay },
  unpaid: { label: '정산 요청', title: (s) => `${s.boss.name}님께\n정산을 요청할게요`, make: msgUnpaid },
};

// ---------- 화면 틀 ----------
const app = () => $('#app');
const TABS = [
  ['today', '#/', '오늘', '<circle cx="12" cy="12" r="9"/><path d="M8 12.5l2.8 2.8L16 9.5"/>'],
  ['cal', '#/cal', '달력', '<rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M3.5 10h17M8 3v4M16 3v4"/>'],
  ['pay', '#/pay', '받을 돈', '<circle cx="12" cy="12" r="9"/><path d="M8 9l2 6 2-5 2 5 2-6M7.5 12h9"/>'],
];
function page({ back = true, title = '', sub = '', body = '', right = '', tab = '' }) {
  const tabs = tab ? `<nav class="tabs no-print">${TABS.map(([k, h, l, icon]) => `<a href="${h}" class="${k === tab ? 'on' : ''}"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icon}</svg>${l}</a>`).join('')}</nav>` : '';
  app().innerHTML = `<header class="bar no-print">${back ? '<button class="back" data-act="back" aria-label="뒤로">‹</button>' : '<span class="logo"><i>찍</i>찍어둬</span>'}${right}</header>
    <section class="wrap ${tab ? 'tabbed' : ''}">${title ? `<h1>${esc(title)}</h1>` : ''}${sub ? `<p class="sub">${sub}</p>` : ''}${body}</section>${tabs}`;
  window.scrollTo(0, 0); hydratePhotos();
  const first = $('[autofocus]'); if (first) first.focus();
}
const cta = (inner) => `<div class="cta no-print">${inner}</div>`;
const go = (hash) => { location.hash = hash; };
const swap = (hash) => { location.replace(hash); };
const chip = (name, value, label, cur) => `<label><input type="radio" name="${name}" value="${value}" ${String(cur) === String(value) ? 'checked' : ''}>${esc(label)}</label>`;
const manInput = (name, value, extra = '') => `<div class="amt"><input type="text" name="${name}" value="${esc(value)}" inputmode="decimal" data-man autocomplete="off" ${extra}><span>만원</span></div><p class="readout"></p>`;

function sheet(html) {
  closeSheet();
  const el = document.createElement('div');
  el.className = 'sheet no-print';
  el.innerHTML = `<div class="sheet-bg" data-act="closesheet"></div><div class="sheet-body">${html}</div>`;
  document.body.append(el);
}
function closeSheet() { document.querySelectorAll('.sheet').forEach((e) => e.remove()); }

// 지금 해 두면 좋은 일 하나만 고른다. 급한 것(못 받은 돈)이 먼저고, 나머지는 미룰 수 있다.
const snoozed = (s, k) => !!s.snooze?.[k] && daysBetween(s.snooze[k], ymd()) < 3;
function nextTask(s, c) {
  const msgs = s.msgs || []; const who = s.boss.name;
  const od = overdue(s, c);
  if (od !== null && !snoozed(s, 'unpaid')) return { sid: s.id, key: 'unpaid', bad: true, title: `받기로 한 날이 ${od}일 지났어요`, text: `${who}님께 받을 돈 ${kor(c.remain)}`, btn: '정산 요청 보내기', href: `#/send/${s.id}/unpaid` };
  const i = msgs.findIndex((m) => m.type !== 'day' && !m.reply && m.asked !== ymd());
  if (i >= 0) return { sid: s.id, title: `${who}님 답장 왔나요?`, text: '답장 화면을 캡처해서 넣어 두면 가장 확실해요.', btn: '답장 캡처 넣기', act: `data-act="reply" data-site="${s.id}" data-i="${i}"`, later: `data-act="later" data-site="${s.id}" data-i="${i}"`, laterText: '아직 안 왔어요' };
  if (!msgs.some((m) => m.type === 'agree') && !snoozed(s, 'agree')) return { sid: s.id, key: 'agree', title: `${who}님과 한 돈 약속, 문자로 남겨 둘까요?`, text: '말로만 한 약속은 나중에 증명하기 어려워요.', btn: '확인 문자 보내기', href: `#/send/${s.id}/agree` };
  if (!(s.calls || []).length && !snoozed(s, 'calls')) return { sid: s.id, key: 'calls', title: `${who}님과 통화한 녹음이 있나요?`, text: '일당 얘기한 통화를 넣어 두면 증거가 돼요.', btn: '통화 녹음 넣기', href: `#/calls/${s.id}` };
  if (!answered(s) && !snoozed(s, 'q')) return { sid: s.id, key: 'q', title: '질문 4개만 답해 주세요', text: '못 받았을 때 어디에 신고할지 알려 드려요.', btn: '답하기', href: `#/q/${s.id}/0` };
  return null;
}
const taskCard = (t) => (t ? `<div class="task ${t.bad ? 'bad' : ''}"><b>${esc(t.title)}</b><span>${esc(t.text)}</span>
  ${t.href ? `<a class="btn" href="${t.href}">${t.btn}</a>` : `<button class="btn" ${t.act}>${t.btn}</button>`}
  <button class="textbtn" ${t.later || `data-act="snooze" data-site="${t.sid}" data-key="${t.key}"`}>${t.laterText || '나중에 할게요'}</button></div>` : '');

// ---------- 설치 안내 ----------
// 스토어 앱이 아니라서, 브라우저의 "홈 화면에 추가"를 대신 눌러 주거나 방법을 알려 준다.
let installEvent = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvent = e; });
window.addEventListener('appinstalled', () => { installEvent = null; toast('홈 화면에 설치했어요'); route(); });
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const installCard = () => (isInstalled() ? '' : `<div class="card white"><h3>홈 화면에 앱으로 설치하세요</h3><p class="dim" style="margin:4px 0 0">아이콘을 눌러 바로 열 수 있어요.</p><button class="btn soft" data-act="install">앱 설치하기</button></div>`);
function installGuide() {
  const ua = navigator.userAgent;
  const steps = (title, list) => sheet(`<h3>${title}</h3><ol style="padding-left:1.2em;font-size:1.1rem;line-height:1.9;font-weight:600">${list.map((x) => `<li>${x}</li>`).join('')}</ol><button class="btn" data-act="closesheet">알겠어요</button>`);
  if (/KAKAOTALK|NAVER\(|Instagram|FBAN|FBAV|Line\//i.test(ua)) {
    if (/Android/i.test(ua)) { location.href = `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`; }
    return steps('먼저 크롬으로 열어야 해요', ['오른쪽 위 <b>점 세 개(⋮)</b>를 누르세요', '<b>다른 브라우저로 열기</b>를 누르세요', '크롬에서 열리면 <b>앱 설치하기</b>를 다시 누르세요']);
  }
  if (/iPhone|iPad/i.test(ua)) return steps('아이폰에 설치하기', ['사파리 아래쪽 <b>공유 버튼(네모에 화살표)</b>을 누르세요', '<b>홈 화면에 추가</b>를 누르세요', '오른쪽 위 <b>추가</b>를 누르세요']);
  if (/SamsungBrowser/i.test(ua)) return steps('삼성 인터넷에서 설치하기', ['아래쪽 <b>줄 세 개(≡)</b>를 누르세요', '<b>현재 페이지 추가</b>를 누르세요', '<b>홈 화면</b>을 고르고 <b>추가</b>를 누르세요']);
  steps('크롬에서 설치하기', ['오른쪽 위 <b>점 세 개(⋮)</b>를 누르세요', '<b>홈 화면에 추가</b> 또는 <b>앱 설치</b>를 누르세요', '<b>설치</b>를 누르세요']);
}

// ---------- 첫 화면 ----------
function viewHome() {
  const today = ymd();
  const active = S.sites.filter((s) => !s.done);
  const settings = '<a href="#/settings">설정</a>';
  if (!S.sites.length) {
    return page({ back: false, right: settings, title: '일한 날, 일단 찍어둬요\n못 받은 돈을 지켜 드려요',
      sub: '출근·퇴근 버튼만 찍으세요. 증거는 알아서 모아 드려요.',
      body: installCard() + cta('<a class="btn" href="#/new">일 등록하기</a>') });
  }
  // 오늘 기록이 있는 현장, 최근에 일한 현장 순으로 보여 준다.
  const lastOf = (s) => S.days.filter((d) => d.siteId === s.id).map((d) => d.date).sort().pop() || '';
  active.sort((a, b) => lastOf(b).localeCompare(lastOf(a)) || b.createdAt.localeCompare(a.createdAt));
  let body = ''; let task = null;
  for (const s of active) {
    const c = calc(s);
    task ||= nextTask(s, c);
    const day = S.days.find((d) => d.siteId === s.id && d.date === today);
    let action;
    if (!day) action = `<button class="btn big" data-act="checkin" data-site="${s.id}">출근</button>`;
    else if (!day.outAt) action = `<p class="dim" style="margin:0 0 10px">오늘 ${hm(day.inAt)} 출근</p><button class="btn big dark" data-act="checkout" data-day="${day.id}">퇴근</button>`;
    else action = `<a class="note ok" style="display:block;margin-bottom:0" href="#/day/${day.id}">오늘 ${gName(day.gongsu)} 찍었어요 <small>${hm(day.inAt)}~${hm(day.outAt)} · 고치려면 누르세요</small></a>`;
    body += `<div class="card"><h3>${esc(s.name)}</h3><p class="dim" style="margin:2px 0 16px">받을 돈 ${kor(Math.max(c.remain, 0))}</p>${action}</div>`;
  }
  for (const s of S.sites.filter((x) => x.done)) task ||= (overdue(s) !== null ? nextTask(s, calc(s)) : null);
  if (!active.length) body += '<p class="sub">지금 하는 일이 없어요.</p>';
  body += taskCard(task);
  body += '<a class="textbtn" href="#/new">+ 다른 일 등록</a>';
  body += installCard();
  page({ back: false, right: settings, body, tab: 'today' });
}

// ---------- 달력 ----------
// 현장 분들이 수첩과 달력에 일한 날을 적던 방식 그대로 보여 준다.
const HUES = [214, 150, 28, 280, 340, 185];
const siteHue = (id) => HUES[Math.max(S.sites.findIndex((x) => x.id === id), 0) % HUES.length];
function viewCal(ym) {
  const base = /^\d{4}-\d{2}$/.test(ym || '') ? ym : ymd().slice(0, 7);
  const [y, m] = base.split('-').map(Number);
  const lead = new Date(y, m - 1, 1).getDay(); const last = new Date(y, m, 0).getDate();
  const mon = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
  const byDate = {}; let g = 0; let earn = 0;
  for (const d of S.days) {
    if (!d.date.startsWith(base)) continue;
    (byDate[d.date] ||= []).push(d); g += d.gongsu || 0;
    const s = siteOf(d.siteId);
    if (s && s.payType === 'daily') earn += (d.gongsu || 0) * (s.dailyRate || 0) + (d.night ? s.nightRate || 0 : 0);
  }
  let cells = '<i></i>'.repeat(lead);
  for (let i = 1; i <= last; i++) {
    const date = `${base}-${pad(i)}`; const rec = byDate[date];
    const n = rec ? sum(rec, (d) => d.gongsu) : 0;
    const who = rec ? (rec.length > 1 ? `${rec.length}곳` : (siteOf(rec[0].siteId)?.boss.name || '').slice(0, 3)) : '';
    const hue = rec ? siteHue(rec[0].siteId) : 0;
    cells += `<button data-act="calday" data-date="${date}" class="${date === ymd() ? 'today' : ''} ${rec ? 'has' : ''} ${date > ymd() ? 'future' : ''}" ${rec ? `style="--h:${hue}"` : ''}><span>${i}</span><b>${rec ? n : ''}</b><small>${esc(who)}</small></button>`;
  }
  page({ back: false, tab: 'cal', right: '<a href="#/settings">설정</a>',
    body: `<div class="calhead"><a href="#/cal/${mon(new Date(y, m - 2, 1))}" aria-label="이전 달">‹</a><h1>${y}년 ${m}월</h1><a href="#/cal/${mon(new Date(y, m, 1))}" aria-label="다음 달">›</a></div>
      <div class="hero"><div class="num">${g}일치</div><div class="dim">${earn ? `일당으로 ${kor(earn)}` : '이번 달 기록이 없어요'}</div></div>
      <div class="cal"><em>일</em><em>월</em><em>화</em><em>수</em><em>목</em><em>금</em><em>토</em>${cells}</div>
      <p class="dim small center">날짜를 누르고 얼마나 일했는지 고르면 끝이에요.</p>` });
}

// ---------- 받을 돈 ----------
function viewPay() {
  const rows = S.sites.map((s) => ({ s, c: calc(s) })).filter((r) => !r.s.done || r.c.remain > 0);
  const total = sum(rows, (r) => Math.max(r.c.remain, 0));
  const doneRows = S.sites.filter((s) => s.done && calc(s).remain <= 0);
  page({ back: false, tab: 'pay', right: '<a href="#/settings">설정</a>',
    body: `<div class="hero"><div class="label">받을 돈</div><div class="num">${kor(total)}</div></div>
      ${rows.map(({ s, c }) => { const od = overdue(s, c); return `<div class="card">
        <div class="between"><h3>${esc(s.name)}</h3><b>${kor(Math.max(c.remain, 0))}</b></div>
        <p class="dim" style="margin:2px 0 0">${c.days.length}일 나가서 ${c.gongsu}일치${c.received ? ` · 받은 돈 ${kor(c.received)}` : ''}</p>
        ${od !== null ? `<a class="note bad" style="display:block" href="#/send/${s.id}/unpaid">받기로 한 날이 ${od}일 지났어요 · 정산 요청 보내기 ›</a>` : ''}
        <a class="btn soft" href="#/money/new/${s.id}/in">돈 받았어요</a>
        <a class="textbtn" href="#/site/${s.id}">문자 · 녹음 · 서류 보기</a></div>`; }).join('') || '<p class="sub">등록한 일이 없어요.</p>'}
      ${doneRows.length ? `<h2>다 받은 일</h2><div class="rows">${doneRows.map((s) => `<a href="#/site/${s.id}"><span>${esc(s.name)}</span><span class="r">정산 끝</span></a>`).join('')}</div>` : ''}` });
}

// ---------- 일 등록: 두 번만 묻는다 ----------
let draft = null;
function viewNew(step) {
  if (!step) { draft = { boss: {}, payType: 'daily' }; return swap('#/new/boss'); }
  if (!draft) return swap('#/new');
  const form = (inner, btn = '다음') => `<form data-form="new" data-step="${step}">${inner}${cta(`<button class="btn" type="submit">${btn}</button>`)}</form>`;
  if (step === 'boss') return page({ title: '누구 일을 하시나요?', sub: '나를 부르고 돈을 주기로 한 사람이에요.',
    body: form(`${canPickContact() ? '<button type="button" class="btn" data-act="contact">연락처에서 고르기</button><p class="dim center" style="margin:18px 0 0">또는 직접 적기</p>' : ''}
      <label class="f">이름<input type="text" name="bossName" value="${esc(draft.boss.name)}" placeholder="예: 김영수" required></label>
      <label class="f">전화번호<input type="tel" name="bossPhone" value="${esc(draft.boss.phone)}" placeholder="010-0000-0000" inputmode="tel"></label>`) });
  if (step === 'pay') return page({ title: `${draft.boss.name}님께\n얼마 받기로 하셨나요?`,
    body: form(`<div class="chips">${chip('payType', 'daily', '하루 일당', draft.payType)}${chip('payType', 'lump', '공사 전체 금액', draft.payType)}</div>
      <div class="only-daily">
        <div class="chips">${[20, 25, 30, 35].map((v) => `<button type="button" class="chip" data-act="setman" data-name="dailyRate" data-v="${v}">${v}만</button>`).join('')}</div>
        <label class="f">하루 일당${manInput('dailyRate', manStr(draft.dailyRate))}</label>
      </div>
      <div class="only-lump"><label class="f">공사 전체 금액${manInput('lump', manStr(draft.lump))}</label></div>`, '등록 끝내기') });
  swap('#/new');
}
function viewWelcome(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  page({ back: false, title: '등록 끝났어요\n이제 출근 버튼만 누르면 돼요',
    sub: `${esc(s.boss.name)}님 · ${s.payType === 'daily' ? '일당 ' + kor(s.dailyRate) : '공사 금액 ' + kor(s.lump)}`,
    body: `<p class="dim">시간 있으면 지금 해 두세요. 안 해도 나중에 알려 드려요.</p>
      <a class="choice" href="#/calls/${s.id}">통화 녹음 넣기<small>${esc(s.boss.name)}님과 일당 얘기한 통화가 있으면</small></a>
      <a class="choice" href="#/send/${s.id}/agree">돈 약속 확인 문자 보내기<small>답장을 받아 두면 가장 확실해요</small></a>
      ${cta('<button class="btn" data-act="swap" data-to="#/">홈으로</button>')}` });
}

// ---------- 문자 보내기 ----------
function viewSend(siteId, type, dayId) {
  const s = siteOf(siteId); const def = MSG[type];
  if (!s || !def) return swap('#/');
  const day = dayId && dayId !== '-' ? S.days.find((d) => d.id === dayId) : null;
  const next = `#/site/${s.id}`;
  const via = { sms: '문자로 보내기', share: '카톡으로 보내기', copy: '글자 복사하기' }[s.channel] || '보내기';
  // 문자에 꼭 필요한 것만, 필요한 순간에 묻는다.
  const needName = !S.me.name;
  const needWhen = type === 'agree' && !s.payDate && !s.payNote && !s.whenAsked;
  const meta = needName || needWhen ? `<form data-auto="sendmeta" data-site="${s.id}">
      ${needName ? '<label class="f">내 이름 (문자 첫 줄에 들어가요)<input type="text" name="me" placeholder="이름" autocomplete="name"></label>' : ''}
      ${needWhen ? `<label class="f">돈은 언제 받기로 하셨나요?</label><div class="chips col">${chip('when', 'end', '일 끝나는 날', '')}${chip('when', 'date', '날짜를 정했어요', '')}${chip('when', 'none', '아직 안 정했어요', '')}</div>
        <div class="only-date"><label class="f">받기로 한 날<input type="date" name="payDate"></label></div>` : ''}
      <h2>보낼 문자</h2></form>` : '';
  const d = `data-site="${s.id}" data-type="${type}" data-day="${day ? day.id : ''}" data-next="${next}"`;
  page({ title: def.title(s), sub: meta ? '' : '고치고 싶으면 아래 글을 눌러 바로 고치세요.',
    body: `${meta}<textarea id="msgtext" class="msg" rows="7">${esc(def.make(s, day))}</textarea>
      <p class="dim small">답장이 오면 그 화면을 캡처해 두세요. 앱이 다시 물어볼게요.</p>
      ${cta(`<button class="btn" data-act="send" ${d}>${via}</button>${s.channel ? `<button class="textbtn" data-act="pickvia" ${d}>다른 방법으로 보내기</button>` : ''}`)}
      <div style="height:${s.channel ? 60 : 0}px"></div>` });
}
function viaSheet(el) {
  const d = `data-site="${el.dataset.site}" data-type="${el.dataset.type}" data-day="${el.dataset.day}" data-next="${el.dataset.next}"`;
  sheet(`<h3>어떻게 보낼까요?</h3><p class="dim">평소 그분과 연락하는 방법을 고르세요.</p>
    <button class="choice" data-act="via" data-via="sms" ${d}>문자</button>
    <button class="choice" data-act="via" data-via="share" ${d}>카카오톡<small>다른 앱으로도 보낼 수 있어요</small></button>
    <button class="choice" data-act="via" data-via="copy" ${d}>글자만 복사<small>직접 붙여 넣어 보낼게요</small></button>`);
}
async function doSend(el, via) {
  const s = siteOf(el.dataset.site); const text = $('#msgtext').value; const next = el.dataset.next;
  if (!S.me.name) { closeSheet(); $('input[name=me]')?.focus(); return toast('내 이름을 먼저 적어 주세요'); }
  const log = async () => { (s.msgs ||= []).push({ type: el.dataset.type, dayId: el.dataset.day || '', at: new Date().toISOString(), text, via }); s.channel = via; await save(); };
  closeSheet();
  if (via === 'sms') {
    if (!s.boss.phone) return alert('전화번호가 없어요. 현장 정보에서 먼저 적어 주세요.');
    await log(); swap(next);
    location.href = `sms:${s.boss.phone.replace(/[^\d+]/g, '')}?body=${encodeURIComponent(text)}`;
  } else if (via === 'share' && navigator.share) {
    try { await navigator.share({ text }); } catch { return; }
    await log(); swap(next);
  } else {
    try { await navigator.clipboard.writeText(text); } catch { return alert('복사하지 못했어요. 글을 길게 눌러 직접 복사해 주세요.'); }
    await log(); toast('복사했어요. 카톡이나 문자에 붙여 넣으세요'); swap(next);
  }
}

// ---------- 출근·퇴근 흐름 ----------
function viewIn(dayId) {
  const d = S.days.find((x) => x.id === dayId);
  if (!d) return swap('#/');
  page({ back: false, title: `출근 ${hm(d.inAt)}\n기록했어요`, sub: '현장 사진을 한 장 남겨 두면 나중에 증거가 돼요.',
    body: `<div class="done">📸</div>${cta(`<button class="btn" data-act="inphoto" data-day="${d.id}">사진 찍기</button><button class="textbtn" data-act="swap" data-to="#/">건너뛰기</button>`)}` });
}
function viewOut(dayId) {
  const d = S.days.find((x) => x.id === dayId);
  if (!d) return swap('#/');
  const s = siteOf(d.siteId);
  page({ back: false, title: '오늘 얼마나 일하셨나요?', sub: `퇴근 ${hm(d.outAt)} 찍었어요.`,
    body: `<form data-form="out" data-id="${d.id}">
      <div class="chips">${G_OPTS.map((g) => chip('gongsu', g, gName(g), d.gongsu ?? 1)).join('')}</div>
      <label class="switch">야간 작업도 했어요<input type="checkbox" name="night" ${d.night ? 'checked' : ''}></label>
      ${s.nightRate ? '' : `<div class="only-night"><label class="f">야간 추가 금액 (정했으면)${manInput('nightRate', '')}</label></div>`}
      <button type="button" class="btn gray" style="margin-top:22px" data-act="outphoto" data-day="${d.id}">현장 사진 찍기${d.photos?.length ? ` (${d.photos.length}장 있음)` : ''}</button>
      ${cta('<button class="btn" type="submit">오늘 기록 끝내기</button>')}
    </form>` });
}
function viewDone(dayId) {
  const d = S.days.find((x) => x.id === dayId);
  if (!d) return swap('#/');
  const s = siteOf(d.siteId); const c = calc(s);
  page({ back: false, title: '오늘도 수고하셨습니다',
    body: `<div class="card center" style="margin-top:30px"><span class="dim">${esc(s.name)}에서 받을 돈</span><div class="hero" style="margin:4px 0"><div class="num">${kor(Math.max(c.remain, 0))}</div></div><span class="dim">${c.days.length}일 나가서 ${c.gongsu}일치</span></div>
      <a class="textbtn" href="#/send/${s.id}/day/${d.id}">${esc(s.boss.name)}님께 오늘 일한 것 문자로 알리기</a>
      ${cta('<button class="btn" data-act="swap" data-to="#/">확인</button>')}` });
}

// ---------- 현장 ----------
function viewSite(id) {
  const s = siteOf(id);
  if (!s) return swap('#/');
  const c = calc(s); const v = answered(s) ? verdict(s) : null;
  const evidCount = (s.evid || []).length;
  page({ body: `<div class="hero"><div class="label">${esc(s.name)}에서 받을 돈</div><div class="num">${kor(Math.max(c.remain, 0))}</div>
      <div class="dim">${c.days.length}일 나가서 ${c.gongsu}일치${c.received ? ` · 받은 돈 ${kor(c.received)}` : ''}</div></div>
    ${taskCard(nextTask(s, c))}
    ${v ? `<div class="note ${v.level}">${v.title}<small>${v.text}</small></div>` : ''}
    <div class="rows">
      <a href="#/days/${s.id}"><span>일한 날</span><span class="r">${c.days.length}일</span></a>
      <a href="#/moneys/${s.id}"><span>받은 돈 · 쓴 돈</span><span class="r">${c.money.length}건</span></a>
      <a href="#/evid/${s.id}"><span>증거 사진</span><span class="r">${evidCount}장</span></a>
      <a href="#/calls/${s.id}"><span>통화 녹음</span><span class="r">${(s.calls || []).length}개</span></a>
      <a href="#/send/${s.id}/agree"><span>돈 약속 확인 문자</span><span class="r">${(s.msgs || []).some((m) => m.type === 'agree') ? '보냄' : '안 보냄'}</span></a>
      <a href="#/info/${s.id}"><span>현장 정보</span><span class="r">${esc(s.boss.name)}</span></a>
    </div>
    <h2>돈을 못 받았을 때</h2>
    <div class="rows">
      ${c.remain > 0 ? `<a href="#/send/${s.id}/unpaid"><span>정산 요청 문자 보내기</span><span class="r"></span></a>` : ''}
      <a href="#/report/${s.id}"><span>신고용 서류 만들기</span><span class="r"></span></a>
    </div>` });
}

function viewDays(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  const c = calc(s);
  page({ title: '일한 날', sub: `${c.days.length}일 나가서 ${c.gongsu}일치`,
    body: `<div class="rows">${c.days.slice().reverse().map((d) => `<a class="two" href="#/day/${d.id}"><span>${kdate(d.date)}<small>${hm(d.inAt) || '--:--'}~${hm(d.outAt) || '--:--'}${d.manual ? ' · 나중에 적음' : ''}</small></span><span class="r">${gName(d.gongsu ?? 1)}${d.night ? ' · 야간' : ''}</span></a>`).join('') || '<p class="dim" style="padding:0 22px">아직 기록이 없어요. 첫 화면에서 출근 버튼을 누르세요.</p>'}</div>
      ${cta(`<a class="btn soft" href="#/addday/${s.id}">빠뜨린 날 추가</a>`)}` });
}
function viewAddDay(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  page({ title: '어느 날을 추가할까요?', sub: '나중에 적은 기록이라고 표시돼요. 될 수 있으면 그날 바로 버튼을 누르세요.',
    body: `<form data-form="addday" data-site="${s.id}"><input type="date" name="date" value="${ymd()}" max="${ymd()}" required>${cta('<button class="btn" type="submit">추가</button>')}</form>` });
}
function viewDay(id) {
  const d = S.days.find((x) => x.id === id);
  if (!d) return swap('#/');
  const s = siteOf(d.siteId);
  const photos = (d.photos || []).map((p) => ({ id: p.id, caption: `${p.label || ''} ${hm(p.at)}` }));
  page({ title: kdate(d.date), sub: `${esc(s.name)} · 고치면 바로 저장돼요`,
    body: `<form data-auto="day" data-id="${d.id}">
      <div style="display:flex;gap:10px"><label class="f" style="flex:1">출근<input type="time" name="in" value="${hm(d.inAt)}"></label><label class="f" style="flex:1">퇴근<input type="time" name="out" value="${hm(d.outAt)}"></label></div>
      <p class="dim small">${d.manual ? '나중에 직접 적은 기록이에요.' : `버튼으로 기록한 시각: ${hm(d.inAt0) || '-'} ~ ${hm(d.outAt0) || '-'}`}
        ${d.inGeo || d.outGeo ? '<br>위치도 기록됐어요.' : '<br>위치는 기록되지 않았어요. 휴대전화 설정에서 위치를 켜 주세요.'}</p>
      <label class="f">얼마나 일했나</label><div class="chips">${G_OPTS.map((g) => chip('gongsu', g, gName(g), d.gongsu ?? 1)).join('')}</div>
      <label class="switch">야간 작업을 했어요<input type="checkbox" name="night" ${d.night ? 'checked' : ''}></label>
      <label class="f">한 일 · 받은 지시<textarea name="memo" placeholder="자판의 마이크 버튼으로 말해도 돼요">${esc(d.memo)}</textarea></label>
      <label class="f">같이 일한 사람 (이름, 연락처)<input type="text" name="mates" value="${esc(d.mates)}" placeholder="나중에 확인해 줄 수 있는 사람"></label>
    </form>
    <h2>현장 사진</h2>${photoGrid(photos)}
    <button class="btn gray" style="margin-top:12px" data-act="dayphoto" data-day="${d.id}">사진 찍기</button>
    <a class="btn soft" href="#/send/${s.id}/day/${d.id}">작업 확인 문자 보내기</a>
    <button class="textbtn danger" data-act="delday" data-day="${d.id}">이 날 기록 지우기</button>` });
}

const CATS = { in: ['인건비', '자재비', '구분 없이 받음'], out: ['자재 구입', '식대·경비', '다른 기술자에게 준 돈'] };
function viewMoneys(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  const c = calc(s);
  page({ title: '받은 돈 · 쓴 돈',
    body: `<table>
      <tr><td>${c.daily ? `인건비 (${c.gongsu}일치 × ${kor(s.dailyRate)})` : '공사 금액'}</td><td class="num">${kor(c.baseLabor)}</td></tr>
      ${c.nightLabor ? `<tr><td>야간 (${c.nights}일 × ${kor(s.nightRate)})</td><td class="num">${kor(c.nightLabor)}</td></tr>` : ''}
      ${c.spent ? `<tr><td>내가 낸 자재비·경비${c.daily ? '' : ' (공사 금액에 포함)'}</td><td class="num">${kor(c.spent)}</td></tr>` : ''}
      <tr><td>받은 돈</td><td class="num">− ${kor(c.received)}</td></tr>
      <tr class="total"><td>남은 돈</td><td class="num">${kor(c.remain)}</td></tr></table>
    ${c.helpers ? `<p class="dim small">다른 기술자에게 준 ${kor(c.helpers)}은 따로 적어만 두고 위 계산에는 넣지 않았어요.</p>` : ''}
    <div class="rows" style="margin-top:20px">${c.money.slice().reverse().map((m) => `<a class="two" href="#/money/edit/${m.id}"><span>${esc(m.cat)}<small>${kdate(m.date)}${m.memo ? ' · ' + esc(m.memo) : ''}</small></span><span class="amount ${m.kind === 'in' ? 'plus' : 'minus'}">${m.kind === 'in' ? '+' : '−'} ${kor(m.amount)}</span></a>`).join('')}</div>
    ${cta(`<a class="btn" href="#/money/new/${s.id}">기록 추가</a>`)}` });
}
function viewMoney(siteId, kind, id) {
  const m = id ? S.money.find((x) => x.id === id) : { siteId, kind, date: ymd() };
  if (!m || !siteOf(m.siteId)) return swap('#/');
  if (!m.kind) return page({ title: '무엇을 적을까요?',
    body: `<a class="choice" href="#/money/new/${siteId}/in">받은 돈<small>일당, 자재비 등 입금받은 돈</small></a>
      <a class="choice" href="#/money/new/${siteId}/out">내가 쓴 돈<small>자재 구입, 식대, 다른 기술자에게 준 돈</small></a>` });
  const isIn = m.kind === 'in';
  page({ title: isIn ? '얼마 받으셨나요?' : '얼마 쓰셨나요?',
    body: `<form data-form="money" data-id="${id || ''}" data-site="${m.siteId}" data-kind="${m.kind}">
      <div class="amt"><input type="text" name="amount" value="${m.amount ? m.amount.toLocaleString('ko-KR') : ''}" inputmode="numeric" data-won autocomplete="off" ${id ? '' : 'autofocus'} required><span>원</span></div><p class="readout"></p>
      <div class="chips col">${CATS[m.kind].map((c, i) => chip('cat', c, c, m.cat || CATS[m.kind][0])).join('')}</div>
      <label class="f">날짜<input type="date" name="date" value="${esc(m.date)}" required></label>
      <label class="f">메모 (안 적어도 돼요)<input type="text" name="memo" value="${esc(m.memo)}" placeholder="${isIn ? '보낸 사람 이름' : '산 물건, 받은 사람'}"></label>
      <div id="mphoto">${m.photo ? photoGrid([{ id: m.photo, caption: '' }]) : ''}</div>
      <button class="btn gray" type="button" style="margin-top:16px" data-act="moneyphoto">${isIn ? '입금 화면' : '영수증'} 사진 넣기</button>
      <input type="hidden" name="photo" value="${esc(m.photo || '')}">
      ${id ? `<button class="textbtn danger" type="button" data-act="delmoney" data-id="${id}">이 기록 지우기</button>` : ''}
      ${cta('<button class="btn" type="submit">저장</button>')}
    </form>` });
}

function viewEvid(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  const evid = (s.evid || []).map((p) => ({ id: p.id, caption: `${p.caption || ''} ${kdate(ymd(new Date(p.at)))}` }));
  page({ title: '증거 사진', sub: '답장 캡처, 명함, 견적서, 영수증을 모아 두세요.',
    body: `${photoGrid(evid) || '<p class="dim">아직 없어요.</p>'}
      ${cta(`<button class="btn" data-act="evid" data-site="${s.id}">캡처 · 사진 고르기</button><button class="btn soft" data-act="evid" data-site="${s.id}" data-cam="1">지금 찍기</button>`)}<div style="height:70px"></div>` });
}

// ---------- 통화 녹음 ----------
const canPickContact = () => 'contacts' in navigator && 'ContactsManager' in window;
// 갤럭시 자동 녹음 파일 이름("통화 이름_260829_165503.m4a")에서 상대 이름과 통화 시각을 읽는다.
function parseCallName(file) {
  const m = file.name.match(/^(?:통화\s*|Call recording\s*)?(.*?)_(\d{2})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})\.[a-z0-9]+$/i);
  if (!m) return { who: '', at: new Date(file.lastModified).toISOString() };
  return { who: m[1].trim(), at: new Date(2000 + +m[2], +m[3] - 1, +m[4], +m[5], +m[6], +m[7]).toISOString() };
}
async function sha256(blob) {
  const buf = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function viewCalls(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  const calls = (s.calls || []).slice().sort((a, b) => b.at.localeCompare(a.at));
  page({ title: `${s.boss.name}님과의\n통화 녹음`, sub: calls.length ? `${calls.length}개 · 최근 통화가 위에 있어요` : '통화 녹음을 넣어 두면 신고할 때 증거로 쓸 수 있어요.',
    body: `${calls.length ? '' : `<div class="card"><b>넣는 방법</b><p class="dim" style="margin:6px 0 0">아래 버튼을 누르고, 파일 고르는 화면에서 <b>${esc(s.boss.name)}</b>을 검색하세요. 여러 개를 한 번에 골라도 돼요.<br>갤럭시는 통화 설정에서 '통화 자동 녹음'을 켜 두어야 녹음이 남아요.</p></div>`}
      ${calls.map((c) => `<div class="card white"><div class="between"><b>${kdate(ymd(new Date(c.at)))} ${hm(c.at)}</b><button class="textbtn danger" style="width:auto;padding:0" data-act="delcall" data-site="${s.id}" data-id="${c.id}">빼기</button></div>
        <p class="dim small" style="margin:2px 0 10px">${esc(c.who || c.name)}</p><audio controls preload="none" data-photo="${c.id}" style="width:100%"></audio></div>`).join('')}
      ${cta(`<button class="btn" data-act="addcalls" data-site="${s.id}">통화 녹음 넣기</button>`)}` });
}

function viewQ(id, n) {
  const s = siteOf(id); const x = QUESTIONS[Number(n)];
  if (!s || !x) return swap(`#/site/${id}`);
  page({ title: x.q, sub: `${Number(n) + 1} / ${QUESTIONS.length}`,
    body: x.a.map(([v, l]) => `<button class="choice" data-act="answer" data-site="${s.id}" data-n="${n}" data-val="${v}">${esc(l)}${s.q?.[x.key] === v ? ' ✓' : ''}</button>`).join('') });
}

function viewInfo(id) {
  const s = siteOf(id); if (!s) return swap('#/');
  const v = answered(s) ? verdict(s) : null;
  const t = (label, name, value, extra = '') => `<label class="f">${label}<input type="text" name="${name}" value="${esc(value)}" ${extra}></label>`;
  page({ title: '현장 정보', sub: '많이 적어 둘수록 신고할 때 유리해요. 아는 것만 적으세요.',
    body: `<form data-form="info" data-id="${s.id}">
      ${t('현장 이름', 'name', s.name, 'required')}
      ${t('현장 주소', 'address', s.address)}
      <h2>일을 준 사람</h2>
      ${t('이름', 'bossName', s.boss.name, 'required')}
      <label class="f">전화번호<input type="tel" name="bossPhone" value="${esc(s.boss.phone)}" inputmode="tel"></label>
      ${t('상호 · 사업자등록번호', 'bossCompany', s.boss.company, 'placeholder="명함이나 견적서에 있으면"')}
      ${t('현장에서 지시하는 사람', 'director', s.director, 'placeholder="일 준 사람과 다르면"')}
      ${t('가게 주인 (건축주)', 'owner', s.owner)}
      ${t('일 준 사람 위의 업체', 'upper', s.upper, 'placeholder="인테리어 업체가 따로 있으면"')}
      <h2>돈 약속</h2>
      <div class="chips">${chip('payType', 'daily', '하루 일당', s.payType)}${chip('payType', 'lump', '공사 전체 금액', s.payType)}</div>
      <div class="only-daily"><label class="f">하루 일당${manInput('dailyRate', manStr(s.dailyRate))}</label>
        <label class="f">야간 작업 하루 추가${manInput('nightRate', manStr(s.nightRate))}</label></div>
      <div class="only-lump"><label class="f">공사 전체 금액${manInput('lump', manStr(s.lump))}</label></div>
      <label class="f">받기로 한 날<input type="date" name="payDate" value="${esc(s.payDate || '')}"></label>
      ${t('날짜가 없으면 말로', 'payNote', s.payNote, 'placeholder="예: 일 끝나는 날"')}
      ${cta('<button class="btn" type="submit">저장</button>')}
    </form>
    <h2>일하는 방식</h2>
    ${v ? `<div class="note ${v.level}">${v.title}<small>${v.text}${v.against.length ? '<br>이유: ' + v.against.map(esc).join(', ') : ''}<br>참고용이에요. 실제 판단은 노동청과 법원이 해요.</small></div>` : ''}
    <a class="btn gray" href="#/q/${s.id}/0">${v ? '다시 답하기' : '4가지 질문에 답하기'}</a>
    <button class="textbtn" data-act="toggledone" data-site="${s.id}">${s.done ? '다시 진행 중으로 바꾸기' : '이 현장 일이 끝났어요'}</button>
    <button class="textbtn danger" data-act="delsite" data-site="${s.id}">이 현장 기록 전부 지우기</button>` });
}

function viewSettings() {
  page({ title: '설정',
    body: `<form data-form="me">
      <label class="f">내 이름<input type="text" name="name" value="${esc(S.me.name)}" required></label>
      <label class="f">내 전화번호<input type="tel" name="phone" value="${esc(S.me.phone)}" inputmode="tel"></label>
      <button class="btn" type="submit" style="margin-top:20px">저장</button>
    </form>
    <h2>기록 보관</h2>
    <p class="dim">기록은 이 휴대전화 안에만 있어요. 휴대전화를 바꾸면 사라지니 가끔 파일로 받아 가족에게 보내 두세요. 통화 녹음은 용량이 커서 이 파일에 들어가지 않아요. 녹음 원본은 휴대전화에 그대로 두세요.</p>
    <button class="btn soft" data-act="backup">기록을 카톡 · 파일로 보내 두기</button>
    ${S.backupAt ? `<p class="dim small center">마지막으로 보낸 날: ${kdate(S.backupAt)}</p>` : ''}
    <button class="btn gray" data-act="restore">받아 둔 파일에서 되살리기</button>` });
}

function viewReport(id) {
  const s = siteOf(id);
  if (!s) return swap('#/');
  const c = calc(s); const v = answered(s) ? verdict(s) : null;
  const q = s.q || {};
  const ans = (key) => { const x = QUESTIONS.find((y) => y.key === key); const a = x.a.find(([val]) => val === q[key]); return a ? a[1] : ''; };
  const blank = (t) => (t ? esc(t) : '<span class="blank">&nbsp;</span>');
  const evidence = []; let n = 0;
  for (const m of s.msgs || []) evidence.push([`증${pad(++n)}`, `${MSG[m.type].label} 문자 발송 기록`, kstamp(m.at), m.reply ? '답장 캡처 있음. 휴대전화의 대화 원본도 함께 제출' : '휴대전화의 대화 원본과 답장 화면을 함께 제출']);
  for (const p of s.evid || []) evidence.push([`증${pad(++n)}`, `사진: ${p.caption || '증거 사진'}`, kstamp(p.at), '아래 사진']);
  const dayPhotos = c.days.flatMap((d) => (d.photos || []).map((p) => ({ id: p.id, caption: `${kdate(d.date)} ${p.label || ''} ${hm(p.at)}` })));
  if (dayPhotos.length) evidence.push([`증${pad(++n)}`, `현장 사진 ${dayPhotos.length}장`, `${kdate(c.days[0].date)}~${kdate(c.last)}`, '아래 사진']);
  const receipts = c.money.filter((m) => m.photo).map((m) => ({ id: m.photo, caption: `${kdate(m.date)} ${m.cat} ${won(m.amount)}` }));
  if (receipts.length) evidence.push([`증${pad(++n)}`, `영수증·입금 화면 ${receipts.length}장`, '', '아래 사진']);

  page({ body: `<div class="no-print"><h1>신고용 서류</h1><p class="sub">내용을 확인하고 인쇄하거나 PDF로 저장하세요. 빈칸은 직접 채우면 돼요.</p></div>
  ${cta('<button class="btn" data-act="print">인쇄 · PDF로 저장</button>')}
  <div class="report">
    <h1>작업 및 미지급 내역 정리</h1>
    <p class="small">작성일 ${kfull(ymd())} · 본인이 휴대전화 앱에 남긴 기록을 정리한 문서입니다. 당일 기록과 나중에 적은 기록은 4번 표에 구분해 두었습니다.</p>
    <h2>1. 당사자와 현장</h2>
    <table>
      <tr><th>작성자(일한 사람)</th><td>${blank(S.me.name)} / ${blank(S.me.phone)}</td></tr>
      <tr><th>일을 준 사람</th><td>${blank(s.boss.name)} / ${blank(s.boss.phone)}</td></tr>
      <tr><th>상호·사업자등록번호</th><td>${blank(s.boss.company)}</td></tr>
      <tr><th>현장</th><td>${esc(s.name)} / ${blank(s.address)}</td></tr>
      <tr><th>현장에서 지시한 사람</th><td>${blank(s.director || s.boss.name)}</td></tr>
      <tr><th>가게 주인(건축주)</th><td>${blank(s.owner)}</td></tr>
      <tr><th>위 단계 업체</th><td>${blank(s.upper)}</td></tr>
    </table>
    <h2>2. 약정 내용</h2>
    <table>
      <tr><th>대금 방식</th><td>${c.daily ? `일당 ${won(s.dailyRate)}${s.nightRate ? `, 야간 하루 ${won(s.nightRate)} 추가` : ''}` : `공사 전체 ${won(s.lump)}`}</td></tr>
      <tr><th>지급하기로 한 날</th><td>${s.payDate ? kfull(s.payDate) : blank(s.payNote)}</td></tr>
      <tr><th>약정 확인 문자</th><td>${(s.msgs || []).filter((m) => m.type === 'agree').map((m) => kstamp(m.at) + ' 발송').join(', ') || '발송 기록 없음'}</td></tr>
    </table>
    <h2>3. 일한 방식</h2>
    <table>
      <tr><th>작업 내용·순서를 정한 사람</th><td>${blank(ans('dir'))}</td></tr>
      <tr><th>자재 부담</th><td>${blank(ans('mat'))}</td></tr>
      <tr><th>다른 기술자</th><td>${blank(ans('help'))}</td></tr>
      <tr><th>견적서·세금계산서 발행</th><td>${blank(ans('doc'))}</td></tr>
    </table>
    ${v ? `<p class="small">앱의 참고 분류: ${v.title}. 실제 판단은 조사 기관이 합니다.</p>` : ''}
    <h2>4. 날짜별 작업 내역</h2>
    <div class="scroll"><table class="days">
      <tr><th>날짜</th><th>출근~퇴근</th><th class="num">공수</th><th>야간</th><th>한 일·지시 / 같이 일한 사람</th><th>기록 방법</th></tr>
      ${c.days.map((d) => `<tr><td>${kdate(d.date)}</td><td>${hm(d.inAt) || '-'}~${hm(d.outAt) || '-'}</td><td class="num">${d.gongsu ?? ''}</td><td>${d.night ? '예' : ''}</td>
        <td>${esc(d.memo || '')}${d.mates ? `<br>동료: ${esc(d.mates)}` : ''}</td>
        <td class="small">${d.manual ? '나중에 직접 적음' : `당일 버튼 기록${d.edited ? ' (시각 수정함)' : ''}`}${d.inGeo ? '<br>위치 기록 있음' : ''}</td></tr>`).join('')}
      <tr class="total"><td colspan="2">합계 ${c.days.length}일</td><td class="num">${c.gongsu}</td><td>${c.nights ? c.nights + '일' : ''}</td><td colspan="2"></td></tr>
    </table></div>
    <h2>5. 금액 산정</h2>
    <table>
      ${c.daily ? `<tr><td>인건비: ${c.gongsu}공수 × ${won(s.dailyRate)}</td><td class="num">${won(c.baseLabor)}</td></tr>` : `<tr><td>공사 금액</td><td class="num">${won(c.baseLabor)}</td></tr>`}
      ${c.nightLabor ? `<tr><td>야간 작업: ${c.nights}일 × ${won(s.nightRate)}</td><td class="num">${won(c.nightLabor)}</td></tr>` : ''}
      ${c.daily && c.spent ? `<tr><td>본인이 낸 자재비·경비 (인건비와 구분)</td><td class="num">${won(c.spent)}</td></tr>` : ''}
      <tr><td>받은 돈</td><td class="num">− ${won(c.received)}</td></tr>
      <tr class="total"><td>미지급 금액</td><td class="num">${won(c.remain)}</td></tr>
    </table>
    ${!c.daily && c.spent ? `<p class="small">본인이 낸 자재비·경비 ${won(c.spent)}은 공사 금액에 포함된 것으로 보고 합계에 더하지 않았습니다.</p>` : ''}
    ${c.helpers ? `<p class="small">다른 기술자에게 지급한 ${won(c.helpers)}은 별도 지출로 기록하였으며 위 금액에 더하거나 빼지 않았습니다.</p>` : ''}
    ${c.money.length ? `<table><tr><th>날짜</th><th>구분</th><th>내용</th><th class="num">금액</th></tr>
      ${c.money.map((m) => `<tr><td>${kdate(m.date)}</td><td>${m.kind === 'in' ? '받음' : '지출'}: ${esc(m.cat)}</td><td>${esc(m.memo || '')}</td><td class="num">${won(m.amount)}</td></tr>`).join('')}</table>` : ''}
    <h2>6. 증거 목록</h2>
    ${evidence.length ? `<table><tr><th>번호</th><th>자료</th><th>일시</th><th>비고</th></tr>
      ${evidence.map((e) => `<tr>${e.map((x) => `<td>${esc(x)}</td>`).join('')}</tr>`).join('')}</table>` : '<p>앱에 저장된 증거가 없습니다.</p>'}
    ${(s.calls || []).length ? `<p class="small"><b>통화 녹음 ${s.calls.length}개</b> (원본 파일을 함께 제출. 아래 값은 파일이 바뀌지 않았음을 확인하는 SHA-256 값)</p>
      <div class="scroll"><table><tr><th>통화 일시</th><th>파일 이름</th><th>SHA-256</th></tr>
      ${s.calls.slice().sort((a, b) => a.at.localeCompare(b.at)).map((c) => `<tr><td>${kstamp(c.at)}</td><td>${esc(c.name)}</td><td style="font-size:0.7em;word-break:break-all">${c.sha}</td></tr>`).join('')}</table></div>` : ''}
    <p class="small">따로 준비할 자료: 은행 입금 내역, 통화 녹음 원본 파일, 문자·카톡 대화 원본, 같이 일한 사람의 사실확인서.</p>
    ${photoGrid([...(s.evid || []).map((p) => ({ id: p.id, caption: `${p.caption || ''} ${kstamp(p.at)}` })), ...dayPhotos, ...receipts])}
    <h2>7. 챙겨야 할 기한</h2>
    ${c.last ? `<p class="small">마지막으로 일한 날: ${kfull(c.last)}<br>
      노동청 진정은 가급적 빨리 내세요. 간이대지급금을 받으려면 <b>${kfull(addYears(c.last, 1))}</b> 전에 진정해야 하는 것으로 안내되어 있습니다.<br>
      임금과 공사대금 모두 <b>${kfull(addYears(c.last, 3))}</b>이 지나면 청구하기 어렵습니다(소멸시효 3년).<br>
      기한과 요건은 바뀔 수 있으니 고용노동부 상담전화 1350에서 확인하세요.</p>` : '<p class="small">일한 날 기록이 없습니다.</p>'}
    <h2>8. 본인 확인</h2>
    <p>위 내용은 제가 직접 겪은 사실을 적은 것이며, 확인되지 않은 부분은 빈칸으로 두었습니다.</p>
    <p>날짜 <span class="blank">&nbsp;</span> &nbsp; 이름 ${blank(S.me.name)} &nbsp; 서명 <span class="blank">&nbsp;</span></p>
  </div>` });
}

// ---------- 동작 ----------
async function attachDayPhoto(day, label) {
  const file = await pickPhoto(true);
  if (!file) return false;
  const id = await storePhoto(file);
  (day.photos ||= []).push({ id, label, at: new Date().toISOString() });
  await save();
  return true;
}

const actions = {
  back() { if (history.length > 1) history.back(); else go('#/'); },
  swap(el) { swap(el.dataset.to); },
  closesheet() { closeSheet(); },
  async snooze(el) {
    const s = siteOf(el.dataset.site);
    (s.snooze ||= {})[el.dataset.key] = ymd(); await save(); route();
  },
  calday(el) {
    const date = el.dataset.date;
    if (date > ymd()) return;
    const recs = S.days.filter((d) => d.date === date);
    const sites = S.sites.filter((s) => !s.done || recs.some((d) => d.siteId === s.id));
    if (!sites.length) return toast('먼저 일을 등록해 주세요');
    sheet(`<h3>${kdate(date)}, 얼마나 일하셨나요?</h3>${sites.map((s) => {
      const rec = recs.find((d) => d.siteId === s.id);
      return `${sites.length > 1 ? `<p style="margin:16px 0 0"><b>${esc(s.name)}</b></p>` : ''}<div class="chips">
        ${[0.5, 1, 1.5, 2].map((g) => `<button class="chip ${rec && rec.gongsu === g ? 'on' : ''}" data-act="setg" data-site="${s.id}" data-date="${date}" data-g="${g}">${gName(g)}</button>`).join('')}
        ${rec ? `<button class="chip" data-act="setg" data-site="${s.id}" data-date="${date}" data-g="0">안 함</button>` : ''}</div>
        ${rec ? `<a class="textbtn" href="#/day/${rec.id}">시간 · 메모 · 사진 고치기</a>` : ''}`;
    }).join('')}`);
  },
  async setg(el) {
    const { site, date } = el.dataset; const g = Number(el.dataset.g);
    let day = S.days.find((d) => d.siteId === site && d.date === date);
    if (!g) {
      if (!day) return closeSheet();
      if (!day.manual && !confirm('버튼으로 찍은 기록이에요. 지울까요?')) return;
      S.days = S.days.filter((d) => d !== day);
    } else if (day) day.gongsu = g;
    else S.days.push({ id: uid(), siteId: site, date, gongsu: g, night: false, manual: true, photos: [] });
    await save(); closeSheet(); route();
  },
  async install() {
    if (!installEvent) return installGuide();
    installEvent.prompt(); await installEvent.userChoice; installEvent = null;
  },
  setman(el) {
    const input = $(`input[name=${el.dataset.name}]`);
    input.value = el.dataset.v; input.dispatchEvent(new Event('input', { bubbles: true }));
  },
  async checkin(el) {
    const now = new Date().toISOString();
    const day = { id: uid(), siteId: el.dataset.site, date: ymd(), inAt: now, inAt0: now, gongsu: 1, night: false, photos: [] };
    S.days.push(day); await save();
    getGeo().then(async (g) => { if (g) { day.inGeo = g; await save(); } });
    go(`#/in/${day.id}`);
  },
  async inphoto(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    if (await attachDayPhoto(day, '출근')) { toast('사진을 남겼어요'); swap('#/'); }
  },
  async checkout(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    const now = new Date().toISOString();
    day.outAt = now; day.outAt0 = now; await save();
    getGeo().then(async (g) => { if (g) { day.outGeo = g; await save(); } });
    go(`#/out/${day.id}`);
  },
  async outphoto(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    if (await attachDayPhoto(day, '퇴근')) { toast('사진을 남겼어요'); el.textContent = `현장 사진 찍기 (${day.photos.length}장 있음)`; }
  },
  async dayphoto(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    if (await attachDayPhoto(day, '작업')) route();
  },
  async delday(el) {
    if (!confirm('이 날 기록을 지울까요? 되돌릴 수 없어요.')) return;
    const day = S.days.find((d) => d.id === el.dataset.day);
    S.days = S.days.filter((d) => d !== day); await save();
    swap(`#/days/${day.siteId}`);
  },
  async contact() {
    let picked;
    try { picked = await navigator.contacts.select(['name', 'tel'], { multiple: false }); } catch { return; }
    const c = picked && picked[0]; if (!c) return;
    $('input[name=bossName]').value = (c.name && c.name[0]) || '';
    $('input[name=bossPhone]').value = (c.tel && c.tel[0]) || '';
    $('form[data-form=new]').requestSubmit();
  },
  async addcalls(el) {
    const site = siteOf(el.dataset.site);
    const files = await new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'audio/*,.m4a,.amr,.3gp,.mp3,.wav'; input.multiple = true; input.hidden = true;
      document.body.append(input);
      const done = (v) => { input.remove(); resolve(v); };
      input.onchange = () => done([...input.files]);
      input.addEventListener('cancel', () => done([]));
      input.click();
    });
    if (!files.length) return;
    toast('녹음을 넣는 중이에요');
    let added = 0;
    for (const file of files) {
      const sha = await sha256(file);
      if ((site.calls ||= []).some((c) => c.sha === sha)) continue;
      const id = uid();
      await tx('photos', 'readwrite', (st) => st.put(file, id));
      site.calls.push({ id, name: file.name, size: file.size, sha, ...parseCallName(file) });
      added++;
    }
    await save(); toast(added ? `${added}개 넣었어요` : '이미 들어 있는 녹음이에요'); route();
  },
  async delcall(el) {
    if (!confirm('이 녹음을 앱에서 뺄까요? 휴대전화의 원본 파일은 그대로 있어요.')) return;
    const site = siteOf(el.dataset.site);
    site.calls = site.calls.filter((c) => c.id !== el.dataset.id);
    await tx('photos', 'readwrite', (st) => st.delete(el.dataset.id));
    await save(); route();
  },
  async evid(el) {
    const site = siteOf(el.dataset.site);
    const file = await pickPhoto(!!el.dataset.cam);
    if (!file) return;
    const id = await storePhoto(file);
    (site.evid ||= []).push({ id, caption: '', at: new Date().toISOString() });
    await save(); toast('넣었어요'); route();
  },
  async reply(el) {
    const site = siteOf(el.dataset.site); const m = site.msgs[Number(el.dataset.i)];
    const file = await pickPhoto(false);
    if (!file) return;
    const id = await storePhoto(file);
    (site.evid ||= []).push({ id, caption: `${MSG[m.type].label} 답장`, at: new Date().toISOString() });
    m.reply = id; await save(); toast('답장을 증거로 넣었어요'); route();
  },
  async later(el) {
    siteOf(el.dataset.site).msgs[Number(el.dataset.i)].asked = ymd();
    await save(); route();
  },
  async answer(el) {
    const site = siteOf(el.dataset.site); const n = Number(el.dataset.n);
    (site.q ||= {})[QUESTIONS[n].key] = el.dataset.val; await save();
    swap(n + 1 < QUESTIONS.length ? `#/q/${site.id}/${n + 1}` : `#/info/${site.id}`);
  },
  async moneyphoto() {
    const file = await pickPhoto(false);
    if (!file) return;
    const id = await storePhoto(file);
    $('input[name=photo]').value = id;
    $('#mphoto').innerHTML = photoGrid([{ id, caption: '' }]); hydratePhotos();
  },
  async delmoney(el) {
    if (!confirm('이 기록을 지울까요?')) return;
    const m = S.money.find((x) => x.id === el.dataset.id);
    S.money = S.money.filter((x) => x !== m); await save();
    history.back();
  },
  async toggledone(el) {
    const site = siteOf(el.dataset.site);
    site.done = !site.done; await save();
    toast(site.done ? '끝난 현장으로 옮겼어요' : '진행 중으로 바꿨어요'); swap(`#/site/${site.id}`);
  },
  async delsite(el) {
    const site = siteOf(el.dataset.site);
    if (!confirm(`'${site.name}' 현장의 기록을 전부 지울까요? 되돌릴 수 없어요.`)) return;
    if (prompt('정말 지우려면 "삭제"라고 적으세요.') !== '삭제') return;
    S.sites = S.sites.filter((s) => s !== site);
    S.days = S.days.filter((d) => d.siteId !== site.id);
    S.money = S.money.filter((m) => m.siteId !== site.id);
    await save(); swap('#/');
  },
  send(el) { const s = siteOf(el.dataset.site); return s.channel ? doSend(el, s.channel) : viaSheet(el); },
  pickvia(el) { viaSheet(el); },
  via(el) { return doSend(el, el.dataset.via); },
  print() { window.print(); },
  async backup() {
    toast('파일을 만드는 중이에요');
    const photos = {};
    const audioIds = new Set(S.sites.flatMap((x) => (x.calls || []).map((c) => c.id)));
    const db = await dbp;
    await new Promise((res, rej) => {
      const rq = db.transaction('photos').objectStore('photos').openCursor();
      const pending = [];
      rq.onsuccess = () => {
        const cur = rq.result;
        if (!cur) return Promise.all(pending).then(res, rej);
        const key = cur.key; const blob = cur.value;
        if (audioIds.has(key)) return cur.continue();
        pending.push(new Promise((r) => { const fr = new FileReader(); fr.onload = () => { photos[key] = fr.result; r(); }; fr.readAsDataURL(blob); }));
        cur.continue();
      };
      rq.onerror = () => rej(rq.error);
    });
    const blob = new Blob([JSON.stringify({ app: 'ilgirok', version: 1, at: new Date().toISOString(), state: S, photos })], { type: 'application/json' });
    const file = new File([blob], `찍어둬_${ymd()}.json`, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: '찍어둬 기록' }); S.backupAt = ymd(); await save(); return; } catch { /* 취소하면 파일로 받는다 */ }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = file.name; a.click();
    S.backupAt = ymd(); await save();
  },
  async restore() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/json,.json';
    input.onchange = async () => {
      try {
        const data = JSON.parse(await input.files[0].text());
        if (data.app !== 'ilgirok' || !data.state) throw new Error('찍어둬 기록 파일이 아니에요.');
        if (!confirm('지금 휴대전화에 있는 기록을 이 파일 내용으로 바꿔요. 계속할까요?')) return;
        for (const [id, url] of Object.entries(data.photos || {})) {
          const blob = await (await fetch(url)).blob();
          await tx('photos', 'readwrite', (s) => s.put(blob, id));
        }
        S = Object.assign({ me: { name: '', phone: '' }, sites: [], days: [], money: [] }, data.state);
        await save(); toast('되살렸어요'); go('#/');
      } catch (e) { alert('파일을 읽지 못했어요.\n' + e.message); }
    };
    input.click();
  },
};

const forms = {
  async new(f, fd) {
    const step = f.dataset.step;
    if (step === 'boss') { draft.boss = { name: fd.get('bossName').trim(), phone: fd.get('bossPhone').trim() }; return go('#/new/pay'); }
    draft.payType = fd.get('payType');
    draft.dailyRate = manVal(fd.get('dailyRate')); draft.lump = manVal(fd.get('lump'));
    if (!(draft.payType === 'daily' ? draft.dailyRate : draft.lump)) return alert('금액을 적어 주세요.');
    // 현장 이름은 묻지 않고 사람 이름으로 붙인다. 현장 정보에서 바꿀 수 있다.
    const s = { id: uid(), createdAt: new Date().toISOString(), msgs: [], evid: [], calls: [], q: {}, startDate: ymd(), payDate: '', payNote: '',
      name: `${draft.boss.name}님 일`, autoName: true, ...draft };
    draft = null;
    S.sites.push(s); await save();
    swap('#/'); go(`#/welcome/${s.id}`);
  },
  async out(f, fd) {
    const d = S.days.find((x) => x.id === f.dataset.id); const s = siteOf(d.siteId);
    Object.assign(d, { gongsu: Number(fd.get('gongsu') || 1), night: !!fd.get('night') });
    if (d.night && fd.get('nightRate')) s.nightRate = manVal(fd.get('nightRate'));
    await save();
    swap(`#/done/${d.id}`);
  },
  async addday(f, fd) {
    const siteId = f.dataset.site; const date = fd.get('date');
    if (S.days.some((d) => d.siteId === siteId && d.date === date)) return alert('그 날짜는 이미 기록이 있어요.');
    const day = { id: uid(), siteId, date, gongsu: 1, night: false, manual: true, photos: [] };
    S.days.push(day); await save();
    swap(`#/day/${day.id}`);
  },
  async money(f, fd) {
    const id = f.dataset.id;
    const m = id ? S.money.find((x) => x.id === id) : { id: uid(), siteId: f.dataset.site };
    const amount = num(fd.get('amount'));
    if (!amount) return alert('금액을 적어 주세요.');
    Object.assign(m, { kind: f.dataset.kind, cat: fd.get('cat'), amount, date: fd.get('date'), memo: fd.get('memo').trim(), photo: fd.get('photo') });
    if (!id) S.money.push(m);
    await save(); toast('저장했어요'); swap(`#/moneys/${m.siteId}`);
  },
  async info(f, fd) {
    const s = siteOf(f.dataset.id);
    const payType = fd.get('payType');
    const next = { dailyRate: manVal(fd.get('dailyRate')), lump: manVal(fd.get('lump')) };
    if (!(payType === 'daily' ? next.dailyRate : next.lump)) return alert('금액을 적어 주세요.');
    if (fd.get('name').trim() !== s.name) s.autoName = false;
    Object.assign(s, next, {
      name: fd.get('name').trim(), address: fd.get('address').trim(),
      boss: { name: fd.get('bossName').trim(), phone: fd.get('bossPhone').trim(), company: fd.get('bossCompany').trim() },
      director: fd.get('director').trim(), owner: fd.get('owner').trim(), upper: fd.get('upper').trim(),
      payType, nightRate: manVal(fd.get('nightRate')), payDate: fd.get('payDate'), payNote: fd.get('payNote').trim(),
    });
    await save(); toast('저장했어요'); swap(`#/site/${s.id}`);
  },
  async me(f, fd) {
    S.me = { name: fd.get('name').trim(), phone: fd.get('phone').trim() };
    await save(); toast('저장했어요'); go('#/');
  },
};

// 그날 기록 화면은 고치는 즉시 저장한다.
async function autosaveDay(f) {
  const d = S.days.find((x) => x.id === f.dataset.id); const fd = new FormData(f);
  const at = (t) => (t ? new Date(`${d.date}T${t}:00`).toISOString() : '');
  const inAt = at(fd.get('in')); let outAt = at(fd.get('out'));
  // 자정을 넘겨 퇴근한 경우 다음 날 시각으로 본다.
  if (inAt && outAt && outAt < inAt) outAt = new Date(new Date(outAt).getTime() + 86400000).toISOString();
  if (!d.manual && (hm(inAt) !== hm(d.inAt) || hm(outAt) !== hm(d.outAt))) d.edited = true;
  if (hm(inAt) !== hm(d.inAt)) d.inAt = inAt;
  if (hm(outAt) !== hm(d.outAt)) d.outAt = outAt;
  Object.assign(d, { gongsu: Number(fd.get('gongsu') || 1), night: !!fd.get('night'), memo: fd.get('memo').trim(), mates: fd.get('mates').trim() });
  await save(); toast('저장했어요');
}

const fail = (err) => { console.error(err); alert('문제가 생겼어요.\n' + err); };
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  Promise.resolve().then(() => actions[el.dataset.act](el)).catch(fail);
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form');
  if (!f) return;
  e.preventDefault();
  if (f.dataset.form) Promise.resolve().then(() => forms[f.dataset.form](f, new FormData(f))).catch(fail);
});
document.addEventListener('change', (e) => {
  const f = e.target.closest('form[data-auto=day]');
  if (f) autosaveDay(f).catch(fail);
  const meta = e.target.closest('form[data-auto=sendmeta]');
  if (meta) (async () => {
    const fd = new FormData(meta); const s = siteOf(meta.dataset.site);
    if (fd.has('me') && fd.get('me').trim()) S.me.name = fd.get('me').trim();
    const when = fd.get('when');
    if (when === 'end') s.payNote = '일 끝나는 날';
    if (when === 'none') s.whenAsked = true;
    if (when === 'date') { if (!fd.get('payDate')) return; s.payDate = fd.get('payDate'); }
    await save(); route();
  })().catch(fail);
});
document.addEventListener('input', (e) => {
  const el = e.target;
  if (el.matches?.('[data-won]')) {
    const n = num(el.value.replace(/\./g, ''));
    el.value = n ? n.toLocaleString('ko-KR') : '';
    el.closest('.amt').nextElementSibling.textContent = n >= 10000 ? kor(n) : '';
  } else if (el.matches?.('[data-man]')) {
    const n = manVal(el.value);
    el.closest('.amt').nextElementSibling.textContent = n ? won(n) : '';
  }
});

// ---------- 길찾기 ----------
function route() {
  closeSheet();
  const [, a, b, c, d, e] = location.hash.replace(/^#/, '').split('/');
  const views = {
    new: () => viewNew(b), welcome: () => viewWelcome(b), cal: () => viewCal(b), pay: viewPay, send: () => viewSend(b, c, d), in: () => viewIn(b), out: () => viewOut(b), done: () => viewDone(b),
    site: () => viewSite(b), days: () => viewDays(b), addday: () => viewAddDay(b), day: () => viewDay(b),
    moneys: () => viewMoneys(b), money: () => (b === 'edit' ? viewMoney(null, null, c) : viewMoney(c, d)),
    evid: () => viewEvid(b), calls: () => viewCalls(b), q: () => viewQ(b, c), info: () => viewInfo(b), report: () => viewReport(b), settings: viewSettings,
  };
  (views[a] || viewHome)();
  document.querySelectorAll('[data-man],[data-won]').forEach((el) => el.value && el.dispatchEvent(new Event('input', { bubbles: true })));
}
window.addEventListener('hashchange', route);

load().then(route).catch((e) => { app().innerHTML = `<p style="padding:24px">기록을 불러오지 못했어요. ${esc(e)}</p>`; });
if (navigator.storage?.persist) navigator.storage.persist();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
