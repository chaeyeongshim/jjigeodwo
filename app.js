'use strict';
/* 일기록: 일한 날을 기록하고, 상대의 확인을 받아 두고, 못 받았을 때 한 묶음으로 뽑는 앱.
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
  for (const img of document.querySelectorAll('img[data-photo]')) {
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

// ---------- 확인 문자 ----------
const meName = () => S.me.name || '○○○';
function msgAgree(site) {
  const pay = site.payType === 'daily'
    ? `일당 ${won(site.dailyRate)}${site.nightRate ? `, 야간 작업은 하루 ${won(site.nightRate)} 추가` : ''}`
    : `공사 금액 ${won(site.lump)}`;
  const when = site.payDate ? `${kdate(site.payDate)}` : (site.payNote || '작업 끝나는 날');
  const mat = site.q?.mat === 'me' ? '\n자재비는 영수증대로 따로 정산 부탁드립니다.' : '';
  return `${site.boss.name || ''}님, ${meName()}입니다.\n${site.startDate ? kdate(site.startDate) + '부터 ' : ''}${site.name} 현장${site.address ? `(${site.address})` : ''} 작업 확인드립니다.\n${pay}, 정산은 ${when}로 알고 가겠습니다.${mat}\n맞으면 답장 한 번 부탁드립니다.`;
}
function msgDay(site, day) {
  const night = day.night ? ', 야간 작업 포함' : '';
  const time = day.inAt && day.outAt ? ` (${hm(day.inAt)}~${hm(day.outAt)})` : '';
  return `${site.boss.name || ''}님, ${meName()}입니다.\n오늘 ${kdate(day.date)} ${site.name} 현장 ${day.gongsu}공수${night} 작업 마쳤습니다${time}.${day.memo ? `\n작업: ${day.memo}` : ''}\n확인 부탁드립니다.`;
}
function msgUnpaid(site) {
  const c = calc(site);
  const range = c.days.length ? `${kdate(c.days[0].date)}~${kdate(c.last)}` : '';
  const lines = [];
  if (c.daily) lines.push(`인건비: ${c.gongsu}공수 × ${won(site.dailyRate)} = ${won(c.baseLabor)}`);
  else lines.push(`공사 금액: ${won(c.baseLabor)}`);
  if (c.nightLabor) lines.push(`야간: ${c.nights}일 × ${won(site.nightRate)} = ${won(c.nightLabor)}`);
  if (c.daily && c.spent) lines.push(`제가 낸 자재비·경비: ${won(c.spent)}`);
  if (c.received) lines.push(`받은 돈: ${won(c.received)}`);
  return `${site.boss.name || ''}님, ${meName()}입니다.\n${site.name} 현장 ${range} 정산 내역입니다.\n${lines.join('\n')}\n남은 금액: ${won(c.remain)}\n언제 정산 가능하신지 답장 부탁드립니다.`;
}
const MSG = { agree: ['약정 확인', (s) => msgAgree(s)], day: ['당일 작업 확인', (s, d) => msgDay(s, d)], unpaid: ['정산 요청', (s) => msgUnpaid(s)] };

function msgBox(site, type, dayId) {
  const day = dayId ? S.days.find((d) => d.id === dayId) : null;
  const text = MSG[type][1](site, day);
  const sent = (site.msgs || []).filter((m) => m.type === type && (m.dayId || '') === (dayId || ''));
  return `<div class="msg" id="msg-${type}">${esc(text)}</div>
    ${sent.length ? `<p class="small muted">보낸 기록: ${sent.map((m) => kstamp(m.at)).join(', ')}</p>` : ''}
    <button class="btn" data-act="send" data-site="${site.id}" data-type="${type}" data-day="${dayId || ''}">문자로 보내기</button>
    <div class="row">
      <button class="btn plain sm" data-act="share" data-site="${site.id}" data-type="${type}" data-day="${dayId || ''}">카톡 등으로 보내기</button>
      <button class="btn plain sm" data-act="copy" data-site="${site.id}" data-type="${type}" data-day="${dayId || ''}">글자 복사</button>
    </div>
    <p class="small muted">답장이 오면 그 화면을 캡처해서 아래 '증거 사진'에 넣어 두세요. 상대의 답장이 가장 강한 증거입니다.</p>`;
}
async function logMsg(site, type, dayId, text, via) {
  (site.msgs ||= []).push({ type, dayId: dayId || '', at: new Date().toISOString(), text, via });
  await save();
}

// ---------- 화면 ----------
const app = () => $('#app');
function setView(html) { app().innerHTML = html; window.scrollTo(0, 0); hydratePhotos(); }

function viewHome() {
  const today = ymd();
  const active = S.sites.filter((s) => !s.done);
  const closed = S.sites.filter((s) => s.done);
  let html = '';
  if (!S.me.name) html += `<div class="banner warn">처음이시면 <a href="#/settings">설정에서 이름</a>을 먼저 적어 주세요. 확인 문자에 들어갑니다.</div>`;

  for (const s of S.sites) {
    const c = calc(s); const od = overdue(s, c);
    if (od !== null) html += `<div class="banner bad">${esc(s.name)}: 지급일이 ${od}일 지났습니다. 남은 돈 ${won(c.remain)}. <a href="#/site/${s.id}">정산 요청 보내기</a></div>`;
  }

  if (!active.length) {
    html += `<div class="card"><h3>진행 중인 현장이 없습니다</h3><p class="muted">일을 받으면 먼저 현장을 등록하고, 일당과 지급일을 문자로 확인받으세요.</p></div>`;
  }
  for (const s of active) {
    const day = S.days.find((d) => d.siteId === s.id && d.date === today);
    let action;
    if (!day) action = `<button class="btn big" data-act="checkin" data-site="${s.id}">출근</button>`;
    else if (!day.outAt) action = `<p>출근 ${hm(day.inAt)}</p><button class="btn big out" data-act="checkout" data-day="${day.id}">퇴근</button>`;
    else action = `<p>오늘 ${hm(day.inAt)}~${hm(day.outAt)}, ${day.gongsu}공수 기록됨</p><a class="btn ghost" href="#/day/${day.id}">오늘 기록 보기</a>`;
    const c = calc(s);
    html += `<div class="card">
      <div class="between"><h3>${esc(s.name)}</h3><a href="#/site/${s.id}">자세히</a></div>
      <p class="muted small">${esc(s.boss.name || '')} · ${c.gongsu}공수 · 남은 돈 ${won(Math.max(c.remain, 0))}</p>
      ${s.msgs?.some((m) => m.type === 'agree') ? '' : `<div class="banner warn small">아직 약정 확인 문자를 보내지 않았습니다. <a href="#/site/${s.id}">지금 보내기</a></div>`}
      ${action}
    </div>`;
  }
  html += `<a class="btn ghost" href="#/site/new">+ 새 현장 등록</a>`;
  if (closed.length) {
    html += `<h2>끝난 현장</h2><div class="card list">${closed.map((s) => {
      const c = calc(s);
      return `<a class="item" href="#/site/${s.id}"><div class="between"><b>${esc(s.name)}</b><span class="tag ${c.remain > 0 ? 'bad' : 'ok'}">${c.remain > 0 ? '미수 ' + won(c.remain) : '정산 완료'}</span></div></a>`;
    }).join('')}</div>`;
  }
  setView(html);
}

const radio = (name, value, label, cur) => `<label><input type="radio" name="${name}" value="${value}" ${cur === value ? 'checked' : ''} required>${esc(label)}</label>`;

function viewSiteForm(id) {
  const s = id ? siteOf(id) : { boss: {}, q: {}, payType: 'daily', startDate: ymd() };
  if (!s) return viewHome();
  setView(`<h1>${id ? '현장 정보 고치기' : '새 현장 등록'}</h1>
  <form data-form="site" data-id="${id || ''}">
    <label>현장 이름<span class="hint">예: 행복동 식당</span><input type="text" name="name" value="${esc(s.name)}" required></label>
    <label>현장 주소<input type="text" name="address" value="${esc(s.address)}"></label>
    <label>일 시작하는 날<input type="date" name="startDate" value="${esc(s.startDate)}"></label>

    <h2>일을 준 사람</h2>
    <p class="muted small">나를 부르고, 돈을 주기로 한 사람입니다. 못 받았을 때 신고 상대가 됩니다.</p>
    <label>이름<span class="hint">별명 말고 실제 이름</span><input type="text" name="bossName" value="${esc(s.boss.name)}" required></label>
    <label>전화번호<input type="tel" name="bossPhone" value="${esc(s.boss.phone)}" inputmode="tel"></label>
    <label>상호·사업자등록번호<span class="hint">명함이나 견적서에 있으면 적어 두세요</span><input type="text" name="bossCompany" value="${esc(s.boss.company)}"></label>
    <label>현장에서 지시하는 사람<span class="hint">일 준 사람과 다르면 적으세요</span><input type="text" name="director" value="${esc(s.director)}"></label>
    <label>가게 주인(건축주)<input type="text" name="owner" value="${esc(s.owner)}"></label>
    <label>일 준 사람 위의 업체<span class="hint">인테리어 업체가 따로 있으면</span><input type="text" name="upper" value="${esc(s.upper)}"></label>

    <h2>돈 약속</h2>
    <fieldset><legend>어떻게 받기로 했습니까?</legend><div class="choices">
      ${radio('payType', 'daily', '일당으로 (일한 날만큼)', s.payType)}
      ${radio('payType', 'lump', '공사 전체 얼마로', s.payType)}
    </div></fieldset>
    <label>일당 (원)<input type="text" name="dailyRate" value="${esc(s.dailyRate || '')}" inputmode="numeric" placeholder="300000"></label>
    <label>야간 작업 하루 추가 (원)<span class="hint">정했으면 적으세요</span><input type="text" name="nightRate" value="${esc(s.nightRate || '')}" inputmode="numeric"></label>
    <label>공사 전체 금액 (원)<span class="hint">전체 금액으로 받기로 한 경우만</span><input type="text" name="lump" value="${esc(s.lump || '')}" inputmode="numeric"></label>
    <label>돈 받기로 한 날<span class="hint">날짜가 정해졌으면 고르세요. 지나면 알려 드립니다.</span><input type="date" name="payDate" value="${esc(s.payDate)}"></label>
    <label>날짜가 안 정해졌으면<span class="hint">예: 작업 끝나는 날, 매주 금요일</span><input type="text" name="payNote" value="${esc(s.payNote)}"></label>

    <h2>일하는 방식</h2>
    <p class="muted small">못 받았을 때 임금으로 다툴지 공사대금으로 다툴지 가르는 질문입니다.</p>
    ${QUESTIONS.map((x) => `<fieldset><legend>${x.q}</legend><div class="choices">${x.a.map(([v, l]) => radio('q_' + x.key, v, l, s.q[x.key])).join('')}</div></fieldset>`).join('')}

    <button class="btn" type="submit">저장</button>
    <a class="btn plain" href="${id ? '#/site/' + id : '#/'}">취소</a>
  </form>`);
}

function viewSite(id) {
  const s = siteOf(id);
  if (!s) return viewHome();
  const c = calc(s); const v = verdict(s); const od = overdue(s, c);
  const evid = (s.evid || []).map((p) => ({ id: p.id, caption: `${p.caption || ''} ${kstamp(p.at)}` }));
  setView(`<h1>${esc(s.name)}</h1>
  <p class="muted">${esc(s.address || '')}</p>
  ${od !== null ? `<div class="banner bad">지급일이 ${od}일 지났습니다.</div>` : ''}

  <div class="banner ${v.level}"><b>${v.title}</b><br><span class="small">${v.text}${v.against.length ? '<br>이유: ' + v.against.map(esc).join(', ') : ''}<br>참고용 안내이며, 실제 판단은 노동청과 법원이 합니다.</span></div>

  <div class="card"><h3>정산</h3>
    <table>
      ${c.daily ? `<tr><td>인건비 (${c.gongsu}공수 × ${won(s.dailyRate)})</td><td class="num">${won(c.baseLabor)}</td></tr>`
                : `<tr><td>공사 금액</td><td class="num">${won(c.baseLabor)}</td></tr>`}
      ${c.nightLabor ? `<tr><td>야간 (${c.nights}일 × ${won(s.nightRate)})</td><td class="num">${won(c.nightLabor)}</td></tr>` : ''}
      ${c.spent ? `<tr><td>내가 낸 자재비·경비${c.daily ? '' : ' (공사 금액에 포함, 합계 제외)'}</td><td class="num">${won(c.spent)}</td></tr>` : ''}
      <tr><td>받은 돈</td><td class="num">− ${won(c.received)}</td></tr>
      <tr class="total"><td>남은 돈</td><td class="num">${won(c.remain)}</td></tr>
    </table>
    ${c.helpers ? `<p class="small muted">다른 기술자에게 준 돈 ${won(c.helpers)}은 따로 적어 두었고, 위 계산에는 넣지 않았습니다.</p>` : ''}
    <a class="btn ghost sm" href="#/money/new/${s.id}">받은 돈·쓴 돈 적기</a>
  </div>

  <h2>1. 일 시작 전: 약정 확인 문자</h2>
  <div class="card">${msgBox(s, 'agree')}</div>

  <h2>2. 일한 날</h2>
  <div class="card list">
    ${c.days.length ? c.days.map((d) => `<a class="item" href="#/day/${d.id}"><div class="between"><b>${kdate(d.date)}</b><span>${d.gongsu ?? '-'}공수${d.night ? ' · 야간' : ''}</span></div>
      <span class="small muted">${hm(d.inAt) || '--:--'}~${hm(d.outAt) || '--:--'}${d.manual ? ' · 나중에 적음' : ''}${(s.msgs || []).some((m) => m.dayId === d.id) ? ' · 확인 문자 보냄' : ''}</span></a>`).join('')
      : '<p class="muted">아직 기록이 없습니다. 첫 화면에서 출근 버튼을 누르세요.</p>'}
    <button class="btn plain sm" data-act="addday" data-site="${s.id}">지난 날짜 추가</button>
  </div>

  <h2>3. 돈 받은 것·쓴 것</h2>
  <div class="card list">
    ${c.money.length ? c.money.map((m) => `<a class="item" href="#/money/edit/${m.id}"><div class="between"><span>${kdate(m.date)} ${esc(m.cat)}</span><b>${m.kind === 'in' ? '+' : '−'} ${won(m.amount)}</b></div>
      ${m.memo ? `<span class="small muted">${esc(m.memo)}</span>` : ''}</a>`).join('') : '<p class="muted">기록이 없습니다.</p>'}
  </div>

  <h2>4. 증거 사진</h2>
  <div class="card">
    <p class="muted small">문자·카톡 답장 캡처, 명함, 견적서, 영수증, 현장 사진을 모아 두세요.</p>
    ${photoGrid(evid)}
    <div class="row">
      <button class="btn plain sm" data-act="evid" data-site="${s.id}" data-cam="1">사진 찍기</button>
      <button class="btn plain sm" data-act="evid" data-site="${s.id}">캡처·사진 고르기</button>
    </div>
  </div>

  <h2>5. 돈을 못 받았을 때</h2>
  <div class="card">
    ${c.remain > 0 ? msgBox(s, 'unpaid') : '<p class="muted">남은 돈이 없습니다.</p>'}
    <a class="btn" href="#/report/${s.id}">제출용 묶음 만들기</a>
  </div>

  <a class="btn plain" href="#/site/edit/${s.id}">현장 정보 고치기</a>
  <button class="btn plain" data-act="toggledone" data-site="${s.id}">${s.done ? '다시 진행 중으로' : '이 현장 일 끝남'}</button>
  <button class="btn danger sm" data-act="delsite" data-site="${s.id}">이 현장 기록 전부 지우기</button>`);
}

function viewDay(id) {
  const d = S.days.find((x) => x.id === id);
  if (!d) return viewHome();
  const s = siteOf(d.siteId);
  const photos = (d.photos || []).map((p) => ({ id: p.id, caption: `${p.label || ''} ${hm(p.at)}` }));
  const gs = ['0.5', '1', '1.5', '2'];
  setView(`<h1>${kdate(d.date)}</h1>
  <p class="muted"><a href="#/site/${s.id}">${esc(s.name)}</a></p>
  <form data-form="day" data-id="${d.id}">
    <div class="row">
      <label>출근<input type="time" name="in" value="${hm(d.inAt)}"></label>
      <label>퇴근<input type="time" name="out" value="${hm(d.outAt)}"></label>
    </div>
    <p class="small muted">${d.manual ? '나중에 직접 적은 기록입니다.' : `버튼으로 기록: 출근 ${hm(d.inAt0) || '-'} / 퇴근 ${hm(d.outAt0) || '-'}`}<br>
      출근 위치: ${geoText(d.inGeo)}<br>퇴근 위치: ${geoText(d.outGeo)}</p>
    <fieldset><legend>오늘 몇 공수?</legend><div class="choices inline">
      ${gs.map((g) => radio('gongsu', g, g, String(d.gongsu ?? 1))).join('')}
    </div></fieldset>
    <fieldset><legend>야간 작업을 했습니까?</legend><div class="choices">
      ${radio('night', 'no', '아니오', d.night ? 'yes' : 'no')}
      ${radio('night', 'yes', '예, 늦게까지 했습니다', d.night ? 'yes' : 'no')}
    </div></fieldset>
    <label>오늘 한 일·받은 지시<span class="hint">자판의 마이크 버튼으로 말해서 적어도 됩니다</span><textarea name="memo">${esc(d.memo)}</textarea></label>
    <label>같이 일한 사람<span class="hint">이름과 연락처. 나중에 확인해 줄 수 있는 사람입니다</span><input type="text" name="mates" value="${esc(d.mates)}"></label>
    <button class="btn" type="submit">저장</button>
  </form>

  <h2>현장 사진</h2>
  <div class="card">${photoGrid(photos)}
    <button class="btn plain sm" data-act="dayphoto" data-day="${d.id}">사진 더 찍기</button>
  </div>

  <h2>오늘 작업 확인 문자</h2>
  <div class="card">${msgBox(s, 'day', d.id)}</div>
  <button class="btn danger sm" data-act="delday" data-day="${d.id}">이 날 기록 지우기</button>`);
}

const CATS = { in: ['인건비', '자재비', '구분 없이 받음'], out: ['자재 구입', '식대·경비', '다른 기술자에게 준 돈'] };
function viewMoney(siteId, id) {
  const m = id ? S.money.find((x) => x.id === id) : { siteId, kind: 'in', date: ymd(), cat: '인건비' };
  if (!m) return viewHome();
  const s = siteOf(m.siteId);
  setView(`<h1>${id ? '돈 기록 고치기' : '받은 돈·쓴 돈 적기'}</h1>
  <p class="muted">${esc(s.name)}</p>
  <form data-form="money" data-id="${id || ''}" data-site="${s.id}">
    <fieldset><legend>무엇을 적습니까?</legend><div class="choices">
      ${CATS.in.map((c) => radio('cat', 'in|' + c, '받은 돈: ' + c, m.kind + '|' + m.cat)).join('')}
      ${CATS.out.map((c) => radio('cat', 'out|' + c, '내가 쓴 돈: ' + c, m.kind + '|' + m.cat)).join('')}
    </div></fieldset>
    <label>금액 (원)<input type="text" name="amount" value="${esc(m.amount || '')}" inputmode="numeric" required></label>
    <label>날짜<input type="date" name="date" value="${esc(m.date)}" required></label>
    <label>메모<span class="hint">보낸 사람 이름, 산 물건, 받은 사람 등</span><input type="text" name="memo" value="${esc(m.memo)}"></label>
    ${m.photo ? photoGrid([{ id: m.photo, caption: '영수증·이체 화면' }]) : ''}
    <button class="btn plain sm" type="button" data-act="moneyphoto">${m.photo ? '사진 바꾸기' : '영수증·이체 화면 사진 넣기'}</button>
    <input type="hidden" name="photo" value="${esc(m.photo || '')}">
    <button class="btn" type="submit">저장</button>
    ${id ? `<button class="btn danger sm" type="button" data-act="delmoney" data-id="${id}">이 기록 지우기</button>` : ''}
    <a class="btn plain" href="#/site/${s.id}">취소</a>
  </form>`);
}

function viewSettings() {
  setView(`<h1>설정</h1>
  <form data-form="me">
    <label>내 이름<input type="text" name="name" value="${esc(S.me.name)}" required></label>
    <label>내 전화번호<input type="tel" name="phone" value="${esc(S.me.phone)}"></label>
    <button class="btn" type="submit">저장</button>
  </form>
  <h2>기록 보관</h2>
  <div class="card">
    <p class="muted small">기록은 이 휴대전화 안에만 저장됩니다. 휴대전화를 바꾸거나 브라우저 기록을 지우면 사라지므로, 가끔 파일로 내려받아 가족에게 보내 두세요.</p>
    <button class="btn ghost" data-act="backup">전체 기록 파일로 내려받기</button>
    <button class="btn plain" data-act="restore">내려받은 파일에서 되살리기</button>
  </div>`);
}

function viewReport(id) {
  const s = siteOf(id);
  if (!s) return viewHome();
  const c = calc(s); const v = verdict(s);
  const q = s.q || {};
  const ans = (key) => { const x = QUESTIONS.find((y) => y.key === key); const a = x.a.find(([val]) => val === q[key]); return a ? a[1] : ''; };
  const blank = (t) => (t ? esc(t) : '<span class="blank">&nbsp;</span>');
  const evidence = [];
  let n = 0;
  for (const m of s.msgs || []) evidence.push([`증${pad(++n)}`, `${MSG[m.type][0]} 문자 발송 기록`, kstamp(m.at), '휴대전화 문자·카톡 원본과 답장 화면을 함께 제출']);
  for (const p of s.evid || []) evidence.push([`증${pad(++n)}`, `사진: ${p.caption || '증거 사진'}`, kstamp(p.at), '아래 사진']);
  const dayPhotos = c.days.flatMap((d) => (d.photos || []).map((p) => ({ id: p.id, caption: `${kdate(d.date)} ${p.label || ''} ${hm(p.at)}` })));
  if (dayPhotos.length) evidence.push([`증${pad(++n)}`, `현장 사진 ${dayPhotos.length}장`, `${kdate(c.days[0].date)}~${kdate(c.last)}`, '아래 사진']);
  const receipts = c.money.filter((m) => m.photo).map((m) => ({ id: m.photo, caption: `${kdate(m.date)} ${m.cat} ${won(m.amount)}` }));
  if (receipts.length) evidence.push([`증${pad(++n)}`, `영수증·이체 화면 ${receipts.length}장`, '', '아래 사진']);

  setView(`<div class="no-print">
    <h1>제출용 묶음</h1>
    <p class="muted">아래 내용을 확인하고 인쇄하거나 PDF로 저장하세요. 빈칸은 직접 채웁니다. 사실과 다른 내용은 기록 화면에서 고친 뒤 다시 여세요.</p>
    <button class="btn" data-act="print">인쇄 · PDF로 저장</button>
    <a class="btn plain" href="#/site/${s.id}">돌아가기</a>
  </div>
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
    <p class="small">앱의 참고 분류: ${v.title}. 실제 판단은 조사 기관이 합니다.</p>

    <h2>4. 날짜별 작업 내역</h2>
    <table>
      <tr><th>날짜</th><th>출근~퇴근</th><th class="num">공수</th><th>야간</th><th>한 일·지시 / 같이 일한 사람</th><th>기록 방법</th></tr>
      ${c.days.map((d) => `<tr><td>${kdate(d.date)}</td><td>${hm(d.inAt) || '-'}~${hm(d.outAt) || '-'}</td><td class="num">${d.gongsu ?? ''}</td><td>${d.night ? '예' : ''}</td>
        <td>${esc(d.memo || '')}${d.mates ? `<br>동료: ${esc(d.mates)}` : ''}</td>
        <td class="small">${d.manual ? '나중에 직접 적음' : `당일 버튼 기록${d.edited ? ' (시각 수정함)' : ''}`}${d.inGeo ? '<br>위치 기록 있음' : ''}</td></tr>`).join('')}
      <tr class="total"><td colspan="2">합계 ${c.days.length}일</td><td class="num">${c.gongsu}</td><td>${c.nights ? c.nights + '일' : ''}</td><td colspan="2"></td></tr>
    </table>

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
  </div>`);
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
  async checkin(el) {
    const site = siteOf(el.dataset.site);
    const now = new Date().toISOString();
    const day = { id: uid(), siteId: site.id, date: ymd(), inAt: now, inAt0: now, gongsu: 1, night: false, photos: [] };
    S.days.push(day); await save();
    getGeo().then(async (g) => { if (g) { day.inGeo = g; await save(); } });
    toast(`출근 ${hm(now)} 기록했습니다`);
    viewHome();
    await attachDayPhoto(day, '출근');
  },
  async checkout(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    const now = new Date().toISOString();
    day.outAt = now; day.outAt0 = now; await save();
    getGeo().then(async (g) => { if (g) { day.outGeo = g; await save(); } });
    toast(`퇴근 ${hm(now)} 기록했습니다`);
    location.hash = `#/day/${day.id}`;
    await attachDayPhoto(day, '퇴근');
    route();
  },
  async dayphoto(el) {
    const day = S.days.find((d) => d.id === el.dataset.day);
    if (await attachDayPhoto(day, '작업')) route();
  },
  async addday(el) {
    const date = prompt('추가할 날짜를 적으세요 (예: 2026-12-24)', ymd());
    if (!date) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(toDate(date))) return alert('날짜는 2026-12-24처럼 적어 주세요.');
    if (S.days.some((d) => d.siteId === el.dataset.site && d.date === date)) return alert('그 날짜는 이미 기록이 있습니다.');
    const day = { id: uid(), siteId: el.dataset.site, date, gongsu: 1, night: false, manual: true, photos: [] };
    S.days.push(day); await save();
    location.hash = `#/day/${day.id}`;
  },
  async delday(el) {
    if (!confirm('이 날 기록을 지울까요? 되돌릴 수 없습니다.')) return;
    const day = S.days.find((d) => d.id === el.dataset.day);
    S.days = S.days.filter((d) => d !== day); await save();
    location.hash = `#/site/${day.siteId}`;
  },
  async evid(el) {
    const site = siteOf(el.dataset.site);
    const file = await pickPhoto(!!el.dataset.cam);
    if (!file) return;
    const caption = prompt('무슨 사진입니까? (예: 약정 문자 답장, 명함, 영수증)', '') || '';
    const id = await storePhoto(file);
    (site.evid ||= []).push({ id, caption, at: new Date().toISOString() });
    await save(); route();
  },
  async moneyphoto() {
    const file = await pickPhoto(false);
    if (!file) return;
    $('input[name=photo]').value = await storePhoto(file);
    toast('사진을 넣었습니다. 저장을 누르세요.');
  },
  async delmoney(el) {
    if (!confirm('이 기록을 지울까요?')) return;
    const m = S.money.find((x) => x.id === el.dataset.id);
    S.money = S.money.filter((x) => x !== m); await save();
    location.hash = `#/site/${m.siteId}`;
  },
  async toggledone(el) {
    const site = siteOf(el.dataset.site);
    site.done = !site.done; await save(); route();
  },
  async delsite(el) {
    const site = siteOf(el.dataset.site);
    if (!confirm(`'${site.name}' 현장의 기록을 전부 지울까요? 되돌릴 수 없습니다.`)) return;
    if (prompt('정말 지우려면 "삭제"라고 적으세요.') !== '삭제') return;
    S.sites = S.sites.filter((s) => s !== site);
    S.days = S.days.filter((d) => d.siteId !== site.id);
    S.money = S.money.filter((m) => m.siteId !== site.id);
    await save(); location.hash = '#/';
  },
  async send(el) {
    const site = siteOf(el.dataset.site);
    const text = $(`#msg-${el.dataset.type}`).textContent;
    if (!site.boss.phone) return alert('일 준 사람의 전화번호가 없습니다. 현장 정보에서 먼저 적어 주세요.');
    await logMsg(site, el.dataset.type, el.dataset.day, text, '문자');
    location.href = `sms:${site.boss.phone.replace(/[^\d+]/g, '')}?body=${encodeURIComponent(text)}`;
  },
  async share(el) {
    const site = siteOf(el.dataset.site);
    const text = $(`#msg-${el.dataset.type}`).textContent;
    if (!navigator.share) return actions.copy(el);
    try { await navigator.share({ text }); await logMsg(site, el.dataset.type, el.dataset.day, text, '공유'); route(); } catch { /* 취소 */ }
  },
  async copy(el) {
    const text = $(`#msg-${el.dataset.type}`).textContent;
    try { await navigator.clipboard.writeText(text); toast('복사했습니다. 카톡에 붙여 넣으세요.'); }
    catch { alert('복사하지 못했습니다. 글자를 길게 눌러 직접 복사해 주세요.'); }
  },
  print() { window.print(); },
  async backup() {
    toast('파일을 만드는 중입니다…');
    const photos = {};
    const db = await dbp;
    await new Promise((res, rej) => {
      const rq = db.transaction('photos').objectStore('photos').openCursor();
      const pending = [];
      rq.onsuccess = () => {
        const cur = rq.result;
        if (!cur) return Promise.all(pending).then(res, rej);
        const key = cur.key; const blob = cur.value;
        pending.push(new Promise((r) => { const fr = new FileReader(); fr.onload = () => { photos[key] = fr.result; r(); }; fr.readAsDataURL(blob); }));
        cur.continue();
      };
      rq.onerror = () => rej(rq.error);
    });
    const blob = new Blob([JSON.stringify({ app: 'ilgirok', version: 1, at: new Date().toISOString(), state: S, photos })], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `일기록_${ymd()}.json`; a.click();
  },
  async restore() {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = 'application/json,.json';
    input.onchange = async () => {
      try {
        const data = JSON.parse(await input.files[0].text());
        if (data.app !== 'ilgirok' || !data.state) throw new Error('일기록 파일이 아닙니다.');
        if (!confirm('지금 휴대전화에 있는 기록을 이 파일 내용으로 바꿉니다. 계속할까요?')) return;
        for (const [id, url] of Object.entries(data.photos || {})) {
          const blob = await (await fetch(url)).blob();
          await tx('photos', 'readwrite', (s) => s.put(blob, id));
        }
        S = Object.assign({ me: { name: '', phone: '' }, sites: [], days: [], money: [] }, data.state);
        await save(); toast('되살렸습니다'); location.hash = '#/';
      } catch (e) { alert('파일을 읽지 못했습니다.\n' + e.message); }
    };
    input.click();
  },
};

const forms = {
  async site(f, fd) {
    const id = f.dataset.id;
    const s = id ? siteOf(id) : { id: uid(), createdAt: new Date().toISOString(), msgs: [], evid: [] };
    const payType = fd.get('payType');
    if (payType === 'daily' && !num(fd.get('dailyRate'))) return alert('일당 금액을 적어 주세요.');
    if (payType === 'lump' && !num(fd.get('lump'))) return alert('공사 전체 금액을 적어 주세요.');
    Object.assign(s, {
      name: fd.get('name').trim(), address: fd.get('address').trim(), startDate: fd.get('startDate'),
      boss: { name: fd.get('bossName').trim(), phone: fd.get('bossPhone').trim(), company: fd.get('bossCompany').trim() },
      director: fd.get('director').trim(), owner: fd.get('owner').trim(), upper: fd.get('upper').trim(),
      payType, dailyRate: num(fd.get('dailyRate')), nightRate: num(fd.get('nightRate')), lump: num(fd.get('lump')),
      payDate: fd.get('payDate'), payNote: fd.get('payNote').trim(),
      q: Object.fromEntries(QUESTIONS.map((x) => [x.key, fd.get('q_' + x.key)])),
    });
    if (!id) S.sites.push(s);
    await save(); location.hash = `#/site/${s.id}`;
  },
  async day(f, fd) {
    const d = S.days.find((x) => x.id === f.dataset.id);
    const at = (t) => (t ? new Date(`${d.date}T${t}:00`).toISOString() : '');
    const inAt = at(fd.get('in')); let outAt = at(fd.get('out'));
    // 자정을 넘겨 퇴근한 경우 다음 날 시각으로 본다.
    if (inAt && outAt && outAt < inAt) outAt = new Date(new Date(outAt).getTime() + 86400000).toISOString();
    if (!d.manual && (hm(inAt) !== hm(d.inAt) || hm(outAt) !== hm(d.outAt))) d.edited = true;
    if (hm(inAt) !== hm(d.inAt)) d.inAt = inAt;
    if (hm(outAt) !== hm(d.outAt)) d.outAt = outAt;
    Object.assign(d, { gongsu: Number(fd.get('gongsu')), night: fd.get('night') === 'yes', memo: fd.get('memo').trim(), mates: fd.get('mates').trim() });
    await save(); toast('저장했습니다'); route();
  },
  async money(f, fd) {
    const id = f.dataset.id;
    const m = id ? S.money.find((x) => x.id === id) : { id: uid(), siteId: f.dataset.site };
    const [kind, cat] = fd.get('cat').split('|');
    const amount = num(fd.get('amount'));
    if (!amount) return alert('금액을 적어 주세요.');
    Object.assign(m, { kind, cat, amount, date: fd.get('date'), memo: fd.get('memo').trim(), photo: fd.get('photo') });
    if (!id) S.money.push(m);
    await save(); location.hash = `#/site/${m.siteId}`;
  },
  async me(f, fd) {
    S.me = { name: fd.get('name').trim(), phone: fd.get('phone').trim() };
    await save(); toast('저장했습니다'); location.hash = '#/';
  },
};

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  e.preventDefault();
  Promise.resolve(actions[el.dataset.act](el)).catch((err) => { console.error(err); alert('문제가 생겼습니다.\n' + err); });
});
document.addEventListener('submit', (e) => {
  const f = e.target.closest('form[data-form]');
  if (!f) return;
  e.preventDefault();
  Promise.resolve(forms[f.dataset.form](f, new FormData(f))).catch((err) => { console.error(err); alert('문제가 생겼습니다.\n' + err); });
});

// ---------- 길찾기 ----------
function route() {
  const [, a, b, c] = location.hash.replace(/^#/, '').split('/');
  if (a === 'site' && b === 'new') return viewSiteForm();
  if (a === 'site' && b === 'edit') return viewSiteForm(c);
  if (a === 'site') return viewSite(b);
  if (a === 'day') return viewDay(b);
  if (a === 'money' && b === 'new') return viewMoney(c);
  if (a === 'money' && b === 'edit') return viewMoney(null, c);
  if (a === 'report') return viewReport(b);
  if (a === 'settings') return viewSettings();
  return viewHome();
}
window.addEventListener('hashchange', route);

load().then(route).catch((e) => { app().innerHTML = `<div class="banner bad">기록을 불러오지 못했습니다. ${esc(e)}</div>`; });
if (navigator.storage?.persist) navigator.storage.persist();
if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
