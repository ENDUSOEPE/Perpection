'use strict';

/**
 * GET /widget?key=<WIDGET_KEY>  →  vercel.json rewrite  →  /api/widget-html
 *
 * 서버 완성형(SSR) 위젯 — 상단 목표 바 + 세로 4단.
 *   ⓪ 연간·월간·주간 목표 3칸(한 행)   ① 지금 할 일   ② 오늘 To-do   ③ 이번 주 캘린더   ④ 만다라트(3×3)
 *
 * ①은 오늘 시간이 명시된 일정·업무(캘린더 시작 시간, To-do due_at, 타임테이블에 따로 배치된 항목)를
 * 시간순으로 먼저 보여주고, 지금 30분 슬롯의 고정 만다라 과업은 뒤에 보조로 붙인다.
 * ③은 월~일 7칸 가로 주간 캘린더다(요일 칸 안에 그날 일정을 시간순으로 쌓는다).
 *
 * 서버가 Supabase 에서 오늘(Asia/Seoul) 데이터를 읽어 완성된 HTML 을 한 번에 돌려준다.
 * JS 가 실행되지 않아도 네 섹션이 모두 채워져 있고, JS 가 실행되면:
 *   - 위젯 높이에 맞춰 위아래 공백 없이 네 섹션이 화면을 꽉 채운다(fit).
 *   - 과업/To-do 를 탭하면 POST /api/widget/toggle 로 완료 체크/해제(낙관적 UI + 실패 시 롤백).
 *   - 만다라트 영역 칸을 탭하면 그 영역 8개 과업 시트가 열려 거기서도 체크할 수 있다.
 *
 * 만다라트 9×9 색 규칙(2026-12-01): 분야마다 오늘 과업 8개에 우선순위가 있고,
 *   - 아직 안 한 과업 중 우선순위가 가장 높은 1개만 그 분야 색(.mi.on)으로 켜진다.
 *   - 완료한 과업은 까맣게 꺼진다(.mi.done). 그래서 8개를 다 하면 그 분야는 전부 까매진다.
 *   - 켜진 칸을 완료하면 그 분야의 다음 순위 칸으로 색이 넘어간다(SSR·클라이언트 동일 규칙).
 */

const { getConfig, checkKey, fetchWidgetData, kstParts, pad2 } = require('../lib/widget-data');

const TZ = 'Asia/Seoul';
const AREA_COLORS = ['#8fa4ff', '#b58cff', '#4fd8a4', '#ffc75f', '#59c8f5', '#ff9e80', '#b9e05f', '#7ee0d5'];

/**
 * 분야별 오늘 과업 우선순위(1순위 → 8순위). 사진의 하루 흐름(근전 → 출근후 → 일과중 → 일과후 → 퇴근후) 기준.
 * tasks.name 과 정확히 같게 둔다. 목록에 없는 과업은 뒤로 보낸다.
 */
const AREA_PRIORITY = {
  '信': ['아침 기도', '감사', '새벽예배', '성경 읽기', '성경필사', '점심기도', '회개', '저녁기도'],
  '心': ['침구 정리', '하루시작', '자기사명서', '카네기 회독', '감정관찰', '참기', '타인을 돕기', '점심휴식'],
  '體': ['체중/상태 측정', '팔굽', '근력운동', '테니스 연습', '달리기', '윗몸', '식단 관리', '컨디셔닝 운동'],
  '學': ['영어공부', '회화 공부', '자격증 공부', '단어 공부', '기억술 훈련', '지식 기록', '전공공부', '공부내용 복습'],
  '能': ['칼기상', '오늘 TOP3 선정', '교범 공부', '문서 단축키 숙달', '자리 정리', '방 정리', '결산', '칼취침'],
  '讀': ['일반 독서', '목표 독서 설정', '역량 독서', '독서노트', '핵심내용 요약', '읽은 내용 설명', '공부 독서', '좋은 문장 수집'],
  '才': ['경제 뉴스', '시장 흐름 확인', '금리 환율 확인', '지출 확인', '기업 공부', '불주공 복습', '보유 기업 점검', '매매일지'],
  '筆': ['더북데이 집필', '글감만들기', '글좋질문', '필사', '생각 기록', '1일1연재', '원고집필', '하루 일기']
};
const AREA_SLUG_TO_NAME = { faith: '信', mind: '心', fitness: '體', study: '學', work: '能', reading: '讀', finance: '才', writing: '筆' };
const PRIO_NONE = 99;

/**
 * 하루 5개 시간대(사진 2026-12-01) — 과업 이름 → 시간대 인덱스(0~4).
 *   0 근전(~05:30 미만) · 1 출근후(05:30~09:00) · 2 일과중(09:00~18:00) · 3 일과후(18:00~20:00) · 4 퇴근후(20:00~)
 * 현재 시간대(curSlot)보다 앞선 시간대의 미완료 과업은 자동 패스된 것처럼 어둡게 두고, 그 분야의 불빛은
 * 남은 시간대(slot >= curSlot) 중 우선순위가 가장 높은 1개에만 켠다.
 */
const SLOT_TASKS = [
  ['아침 기도', '감사', '침구 정리', '하루시작', '자기사명서', '체중/상태 측정', '팔굽', '근력운동',
    '영어공부', '회화 공부', '칼기상', '일반 독서', '더북데이 집필', '글감만들기'],
  ['새벽예배', '성경 읽기', '성경필사', '카네기 회독', '테니스 연습', '자격증 공부', '단어 공부',
    '오늘 TOP3 선정', '목표 독서 설정', '역량 독서', '독서노트', '핵심내용 요약', '읽은 내용 설명',
    '경제 뉴스', '시장 흐름 확인', '금리 환율 확인', '글좋질문', '필사'],
  ['점심기도', '감정관찰', '참기', '타인을 돕기', '점심휴식', '기억술 훈련', '지식 기록', '교범 공부',
    '문서 단축키 숙달', '공부 독서', '좋은 문장 수집', '지출 확인', '생각 기록'],
  ['달리기', '윗몸', '식단 관리', '전공공부', '공부내용 복습', '자리 정리', '기업 공부', '불주공 복습',
    '보유 기업 점검', '매매일지'],
  ['회개', '저녁기도', '컨디셔닝 운동', '방 정리', '결산', '칼취침', '1일1연재', '원고집필', '하루 일기']
];
const SLOT_ANY = 99;                       // 목록에 없는 과업: 시간대 제한 없이 후보로 둔다
const SLOT_BOUNDS = [5 * 60 + 30, 9 * 60, 18 * 60, 20 * 60];
const SLOT_BY_NAME = new Map();
for (let si = 0; si < SLOT_TASKS.length; si++) {
  for (const sn of SLOT_TASKS[si]) SLOT_BY_NAME.set(normName(sn), si);
}

/** KST 분 단위 시각 → 현재 시간대 인덱스(0~4) */
function curSlotOf(min) {
  for (let i = 0; i < SLOT_BOUNDS.length; i++) if (min < SLOT_BOUNDS[i]) return i;
  return 4;
}

/** 과업 이름 → 시간대 인덱스. 사진 목록에 없는 과업은 SLOT_ANY. */
function slotOf(name) {
  const s = SLOT_BY_NAME.get(normName(name));
  return s == null ? SLOT_ANY : s;
}

const URGENCY_ORDER = { TOP: -100, A: 0, B: 1, C: 2 };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
const DAY_FIRST = 4 * 60;       // 04:00
const DAY_LAST = 21 * 60 + 30;  // 21:30 (slot ends 22:00)
const SET_RATIOS = [0.45, 0.45, 0.40, 0.35, 0.35];
const NOW_FIXED_MAX = 2;
const TODO_MAX = 8;
const URGENCY_CLASS = { TOP: 'top', A: 'a', B: 'b', C: 'c' };

/* ---------- utils ---------- */

function esc(v) {
  return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

function fmtNum(n) {
  const v = Math.round(Number(n) || 0);
  return String(v).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

function slice5(v) {
  return v == null ? '' : String(v).slice(0, 5);
}

function hhmm(v) {
  if (!v) return null;
  const m = String(v).slice(0, 5).split(':');
  const h = Number(m[0]), mm = Number(m[1]);
  if (!Number.isFinite(h) || !Number.isFinite(mm)) return null;
  return h * 60 + mm;
}

function slotLabel(min) {
  return pad2(Math.floor(min / 60)) + ':' + pad2(min % 60);
}

function normName(v) {
  return String(v == null ? '' : v).toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, '')
    .replace(/[\s·・,.\-_/+]/g, '');
}

function calcSets(maxValue) {
  const n = Number(maxValue);
  if (!Number.isFinite(n) || n < 0) return [];
  return SET_RATIOS.map(function (r) { return Math.round(n * r); });
}

function dateParts(dateStr) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr || ''));
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  return { y: y, m: mo, d: d, dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() };
}

/* ---------- context ---------- */

function buildCtx(data) {
  const parts = kstParts(new Date());
  const today = data.today || parts.date;
  const areas = Array.isArray(data.areas) ? data.areas : [];
  const areaById = new Map();
  for (const a of areas) areaById.set(String(a.id), a);
  const records = Array.isArray(data.records) ? data.records : [];
  const doneSet = new Set();
  for (const r of records) if (r.completed_date === today) doneSet.add(String(r.task_id));
  return {
    core: data.core || '完璧超人',
    totalXp: Number(data.totalXp) || 0,
    areas: areas,
    areaById: areaById,
    tasks: Array.isArray(data.tasks) ? data.tasks : [],
    todos: Array.isArray(data.todos) ? data.todos : [],
    fixed: Array.isArray(data.fixed) ? data.fixed : [],
    entries: Array.isArray(data.entries) ? data.entries : [],
    workouts: Array.isArray(data.workouts) ? data.workouts : [],
    events: Array.isArray(data.events) ? data.events : [],
    goals: Array.isArray(data.goals) ? data.goals : [],
    week: data.week || { start: today, end: today },
    today: today,
    parts: parts,
    doneSet: doneSet,
    now: parts.min,
    curSlot: curSlotOf(parts.min)
  };
}

function dailyTasks(c) {
  return c.tasks.filter(function (t) { return t.frequency === 'daily'; });
}

/* ---------- 우선순위 ---------- */

/** 분야의 우선순위 목록. 이름(한자)이 우선, 없으면 slug 로 찾는다. */
function priorityOrder(a) {
  if (!a) return null;
  const name = String(a.name == null ? '' : a.name).trim();
  if (AREA_PRIORITY[name]) return AREA_PRIORITY[name];
  const bySlug = AREA_SLUG_TO_NAME[String(a.slug || '')];
  return bySlug && AREA_PRIORITY[bySlug] ? AREA_PRIORITY[bySlug] : null;
}

/** 과업의 우선순위(0부터). 목록에 없으면 PRIO_NONE. 공백·괄호 차이는 normName 으로 보정한다. */
function priorityOf(order, name) {
  if (!order) return PRIO_NONE;
  const raw = String(name == null ? '' : name).trim();
  let i = order.indexOf(raw);
  if (i < 0) {
    const n = normName(raw);
    i = order.findIndex(function (x) { return normName(x) === n; });
  }
  return i < 0 ? PRIO_NONE : i;
}

/** 한 분야의 오늘 과업을 우선순위 순서로 정렬한다(같은 순위·목록에 없는 과업은 원래 순서 유지). */
function sortByPriority(list, order) {
  if (!order) return list;
  return list.map(function (t, i) { return { t: t, i: i, p: priorityOf(order, t.name) }; })
    .sort(function (x, y) { return (x.p - y.p) || (x.i - y.i); })
    .map(function (x) { return x.t; });
}

/** 분야의 지금 켜져 있어야 할 과업 = 미완료 중 우선순위가 가장 높은 하나(없으면 null). */
function activeTask(list, c) {
  for (const t of list) if (!isDone(c, t.id)) return t;
  return null;
}

function isDone(c, id) {
  return c.doneSet.has(String(id));
}

function areaColor(c, area) {
  const i = area ? c.areas.indexOf(area) : -1;
  return AREA_COLORS[(i < 0 ? 0 : i) % AREA_COLORS.length];
}

function workoutsForTask(c, task) {
  const n = normName(task && task.name);
  if (n.length < 2) return [];
  const out = [];
  for (const w of c.workouts) {
    const m = normName(w.name);
    if (m.length < 2) continue;
    if (m === n || m.includes(n) || n.includes(m)) out.push(w);
    if (out.length >= 2) break;
  }
  return out;
}

/* ---------- rows ---------- */

function beginRow(cls, dataAttrs, done) {
  return '<li class="row' + (cls ? ' ' + cls : '') + (done ? ' done' : '') + '" ' + dataAttrs +
    ' role="button" tabindex="0" aria-pressed="' + (done ? 'true' : 'false') + '">' +
    '<span class="box" aria-hidden="true"></span><span class="main">';
}

function taskRow(c, t) {
  const aid = t.area_id != null ? String(t.area_id) : '';
  const a = aid ? c.areaById.get(aid) : null;
  const done = isDone(c, t.id);
  const slot = slotOf(t.name);
  const subbed = !done && slot < c.curSlot;   // 지난 시간대 → 자동 패스처럼 어둡게
  const subs = [];
  for (const w of workoutsForTask(c, t)) {
    const sets = calcSets(w.max_value);
    if (!sets.length) continue;
    const total = sets.reduce(function (x, y) { return x + y; }, 0);
    const nm = String(w.name).replace(/^\([^)]*\)\s*/, '');
    subs.push(esc(nm) + ' ' + sets.join('·') + ' (총 ' + total + ')');
  }
  const attrs = 'data-k="task" data-id="' + esc(t.id) + '" data-tid="' + esc(t.id) + '"' +
    ' data-slot="' + slot + '"' +
    ' data-xp="' + (Math.round(Number(t.xp) || 0)) + '"' +
    (aid ? ' data-area="' + esc(aid) + '"' : '');
  return beginRow(subbed ? 'slotpast' : '', attrs, done) +
    '<span class="title">' +
    (a ? '<span class="han" style="--c:' + areaColor(c, a) + '">' + esc(a.name) + '</span>' : '') +
    esc(t.name) + '</span>' +
    (subs.length ? '<span class="sub">' + subs.join('  /  ') + '</span>' : '') +
    '</span></li>';
}

function dueLabel(c, t) {
  if (!t.due_at) return '';
  const d = new Date(t.due_at);
  if (Number.isNaN(d.getTime())) return '';
  const p = kstParts(d);
  const time = slotLabel(p.min);
  if (p.date === c.today) return '오늘 ' + time;
  const now = c.parts;
  const base = new Date(Date.UTC(now.y, now.m - 1, now.d));
  const target = new Date(Date.UTC(p.y, p.m - 1, p.d));
  const dd = Math.round((target - base) / 86400000);
  const stamp = pad2(p.m) + '/' + pad2(p.d) + ' ' + time;
  if (dd === 1) return '내일 ' + time;
  if (dd === -1) return '어제 ' + stamp;
  if (dd > 1) return 'D-' + dd + ' · ' + stamp;
  return stamp;
}

function todoRow(c, t) {
  const st = t.status || 'pending';
  const done = st === 'completed';
  const u = URGENCY_CLASS[t.urgency || ''] || '';
  const due = dueLabel(c, t);
  const attrs = 'data-k="todo" data-id="' + esc(t.id) + '" data-xp="' + (Math.round(Number(t.xp) || 0)) + '"' +
    ' data-prev="' + esc(done ? 'in_progress' : st) + '"';
  return beginRow(u ? 'u-' + u : '', attrs, done) +
    '<span class="title">' + esc(t.title) + '</span>' +
    (due ? '<span class="sub">' + esc(due) + '</span>' : '') +
    '</span></li>';
}

/* ---------- slot composition ---------- */

function todoCoversSlot(c, t, slotMin) {
  if (!t || !t.due_at) return false;
  const d = new Date(t.due_at);
  if (Number.isNaN(d.getTime())) return false;
  const p = kstParts(d);
  if (p.date !== c.today) return false;
  const dur = Number(t.duration_minutes) > 0 ? Number(t.duration_minutes) : 30;
  return slotMin >= p.min && slotMin < p.min + dur;
}

function slotItems(c, slotMin) {
  const slot = slotLabel(slotMin);
  const entry = c.entries.find(function (e) { return slice5(e.slot_time) === slot; }) || null;
  const fixed = c.fixed.find(function (f) { return slice5(f.slot_time) === slot; }) || null;
  const snapIds = entry && Array.isArray(entry.task_ids) ? entry.task_ids : [];
  const baseIds = (snapIds.length ? snapIds : (fixed && Array.isArray(fixed.task_ids) ? fixed.task_ids : [])).map(String);

  const seenT = new Set();
  const tasks = [];
  for (const id of baseIds) {
    if (seenT.has(id)) continue;
    seenT.add(id);
    const t = c.tasks.find(function (x) { return String(x.id) === id; });
    if (t) tasks.push(t);
  }

  const todoIds = new Set(((entry && entry.todo_ids) || []).map(String));
  const seenD = new Set();
  const todos = c.todos.filter(function (t) {
    if (t.active === false) return false;
    if (t.todo_date !== c.today) return false;
    if (['cancelled', 'postponed'].includes(t.status || 'pending')) return false;
    const byId = todoIds.has(String(t.id));
    if (!byId && !todoCoversSlot(c, t, slotMin)) return false;
    if (seenD.has(String(t.id))) return false;
    seenD.add(String(t.id));
    return true;
  });

  return { slot: slot, tasks: tasks, todos: todos, entry: entry };
}

function nextFixedSlot(c, min) {
  const mins = c.fixed.map(function (f) { return hhmm(f.slot_time); })
    .filter(function (v) { return v != null; })
    .sort(function (a, b) { return a - b; });
  const hit = mins.find(function (v) { return v > min; });
  return hit == null ? null : hit;
}

/* ---------- 기간 목표 · 명시된 시간 일정 ---------- */

/** index.html 의 periodKey() 와 같은 기준(Asia/Seoul 날짜)으로 연·월·ISO 주 키를 만든다. */
function periodKeys(p) {
  function isoWeek(y, m, d) {
    const base = Date.UTC(y, m - 1, d);
    const dow = new Date(base).getUTCDay();                       // 0=일 … 6=토
    const thu = base + (3 - ((dow + 6) % 7)) * 86400000;          // 그 주의 목요일
    const ty = new Date(thu).getUTCFullYear();
    const jan4 = Date.UTC(ty, 0, 4);
    const jdow = new Date(jan4).getUTCDay();
    const firstThu = jan4 + (3 - ((jdow + 6) % 7)) * 86400000;    // 1주차 목요일
    return { y: ty, w: 1 + Math.round((thu - firstThu) / 604800000) };
  }
  const iw = isoWeek(p.y, p.m, p.d);
  return {
    year: String(p.y),
    month: p.y + '-' + pad2(p.m),
    week: iw.y + '-W' + pad2(iw.w)
  };
}

const GOAL_DEFS = [
  { type: 'year', label: '연간', cls: 'g-year' },
  { type: 'month', label: '월간', cls: 'g-month' },
  { type: 'week', label: '주간', cls: 'g-week' }
];

/** 최상단 한 행 3칸: 이번 기간의 연간·월간·주간 목표 */
function renderGoals(c) {
  const keys = periodKeys(c.parts);
  const cells = [];
  for (const d of GOAL_DEFS) {
    const key = keys[d.type];
    const list = c.goals.filter(function (g) {
      if (!g || String(g.period_type || '') !== d.type) return false;
      const k = String(g.period_key || '').trim();
      if (!k) return false;
      return k === key || (d.type === 'week' && k.indexOf(key) === 0);
    }).sort(function (a, b) {
      const sa = Number(a.sort_order) || 0, sb = Number(b.sort_order) || 0;
      if (sa !== sb) return sa - sb;
      return String(a.created_at || '').localeCompare(String(b.created_at || ''));
    });
    const main = list.length ? list[0] : null;
    cells.push('<div class="goal ' + d.cls + (main ? '' : ' none') + '">' +
      '<span class="gl">' + d.label + '</span>' +
      '<span class="gt">' + esc(main ? main.title : '미설정') +
      (list.length > 1 ? '<i class="gm">+' + (list.length - 1) + '</i>' : '') + '</span></div>');
  }
  return { cells: cells.join('') };
}

/**
 * 오늘 시간이 따로 명시된 항목. 고정 만다라트 시간표(timetable_fixed)는 여기에 넣지 않는다.
 *   ① 오늘 캘린더 일정 중 start_time 이 있는 것
 *   ② 오늘 To-do 중 due_at 이 있는 것
 *   ③ 오늘 timetable_entries 중 todo/일정/detail/extra 가 채워진 슬롯
 */
function explicitItems(c) {
  const out = [];
  const seen = new Set();
  function push(item) {
    if (item.key && seen.has(item.key)) return;
    if (item.key) seen.add(item.key);
    out.push(item);
  }
  function todoItem(t, min, time) {
    return {
      key: 'td:' + t.id, min: min, time: time, title: t.title || '',
      sub: (t.status === 'completed') ? '완료' : '',
      kind: 'todo', id: t.id, xp: t.xp, done: t.status === 'completed',
      status: t.status || 'pending',
      dur: Number(t.duration_minutes) > 0 ? Number(t.duration_minutes) : 30
    };
  }
  function eventItem(e, min, time) {
    return {
      key: 'ev:' + e.id, min: min, time: time, title: e.title || '',
      sub: String(e.memo || '').trim(), kind: 'event', dur: 30
    };
  }

  for (const e of c.events) {
    const sd = String(e.event_date || '').slice(0, 10);
    const ed = String(e.end_date || sd).slice(0, 10);
    const covers = sd === c.today || (sd < c.today && ed >= c.today);
    if (!covers) continue;
    const m = hhmm(e.start_time);
    if (m == null) continue;
    push(eventItem(e, m, slice5(e.start_time)));
  }

  for (const t of c.todos) {
    if (t.active === false) continue;
    if (t.todo_date !== c.today) continue;
    if (['cancelled', 'postponed'].includes(t.status || 'pending')) continue;
    if (!t.due_at) continue;
    const d = new Date(t.due_at);
    if (Number.isNaN(d.getTime())) continue;
    const p = kstParts(d);
    if (p.date !== c.today) continue;
    push(todoItem(t, p.min, slotLabel(p.min)));
  }

  for (const en of c.entries) {
    const mins = hhmm(en.slot_time);
    if (mins == null) continue;
    const tids = (Array.isArray(en.todo_ids) ? en.todo_ids : []).map(String);
    const eids = (Array.isArray(en.calendar_event_ids) ? en.calendar_event_ids : []).map(String);
    const detail = String(en.detail_text || '').trim();
    const extra = String(en.extra_text || '').trim();
    if (!tids.length && !eids.length && !detail && !extra) continue;
    if (detail || extra) {
      push({
        key: 'en:' + (en.id || slotLabel(mins)), min: mins, time: slotLabel(mins), title: detail || extra,
        sub: detail && extra ? extra : '', kind: 'time', dur: 30
      });
    }
    for (const id of eids) {
      const ev = c.events.find(function (q) { return String(q.id) === id; });
      if (ev) push(eventItem(ev, mins, slice5(ev.start_time) || slotLabel(mins)));
    }
    for (const id of tids) {
      const td = c.todos.find(function (q) { return String(q.id) === id; });
      if (td) push(todoItem(td, mins, slotLabel(mins)));
    }
  }

  out.sort(function (a, b) {
    if (a.min !== b.min) return a.min - b.min;
    return String(a.title).localeCompare(String(b.title));
  });
  return out;
}

/** 명시된 시간 일정/업무 한 줄 — 왼쪽에 시각, 지난 것은 흐리게 */
function timeRow(c, item) {
  const dur = item.dur || 30;
  const past = item.min + dur <= c.now && !item.done;
  const live = !item.done && c.now >= item.min && c.now < item.min + dur;
  const cls = 'ev' + (past ? ' past' : '') + (live ? ' live' : '') + (item.done ? ' done' : '');
  const inner = '<span class="et">' + esc(item.time) + '</span>' +
    (item.kind === 'todo' ? '<span class="box" aria-hidden="true"></span>' : '') +
    '<span class="main"><span class="title">' + esc(item.title) + '</span>' +
    (item.sub ? '<span class="sub">' + esc(String(item.sub).slice(0, 44)) + '</span>' : '') + '</span>';
  if (item.kind === 'todo') {
    return '<li class="row ' + cls + '" data-pin="1" role="button" tabindex="0" aria-pressed="' +
      (item.done ? 'true' : 'false') + '" data-k="todo" data-id="' + esc(item.id) + '" data-xp="' +
      (Math.round(Number(item.xp) || 0)) + '" data-prev="' + esc(item.done ? 'in_progress' : (item.status || 'pending')) + '">' + inner + '</li>';
  }
  return '<li class="row ' + cls + '" data-pin="1">' + inner + '</li>';
}

/* ---------- sections ---------- */

function renderTop(c) {
  const p = c.parts;
  const daily = dailyTasks(c);
  const done = daily.filter(function (t) { return isDone(c, t.id); }).length;
  const pct = daily.length ? Math.round(done / daily.length * 100) : 0;
  return {
    date: pad2(p.m) + '/' + pad2(p.d),
    dow: '(' + WEEK[p.dow] + ')',
    done: done,
    total: daily.length,
    xp: c.totalXp,
    pct: pct
  };
}

function renderNow(c) {
  const min = c.now;
  const nx = nextFixedSlot(c, min);
  const nextTxt = nx != null ? slotLabel(nx) : '04:00';
  /* 오늘 시간이 명시된 일정·업무를 먼저 깔고, 지금 30분 슬롯의 고정 과업은 뒤에 보조로 붙인다. */
  const explicit = explicitItems(c);
  const explicitTodo = new Set();
  for (const it of explicit) if (it.kind === 'todo') explicitTodo.add(String(it.id));
  let label = '지금 할 일', chip = '', mode = 'now', slotMin = null;

  if (min < DAY_FIRST) {
    mode = 'before'; slotMin = DAY_FIRST; label = '다음 할 일';
    chip = slotLabel(slotMin) + '–' + slotLabel(slotMin + 30);
  } else if (min >= DAY_LAST + 30) {
    mode = 'after'; label = '오늘 마무리';
  } else {
    slotMin = Math.floor(min / 30) * 30;
    chip = slotLabel(slotMin) + '–' + slotLabel(slotMin + 30);
  }

  if (mode === 'after' && !explicit.length) {
    const daily = dailyTasks(c);
    const done = daily.filter(function (t) { return isDone(c, t.id); }).length;
    const left = c.todos.filter(function (t) {
      return t.active !== false && t.todo_date === c.today &&
        ['pending', 'in_progress'].includes(t.status || 'pending');
    }).length;
    const empty = '<b>오늘 완료 ' + done + '/' + daily.length + '</b>' +
      (left ? '<span class="dot">·</span>남은 To-do <b>' + left + '</b>' : '') +
      '<span class="dot">·</span>다음 <b>04:00</b>';
    return { label: label, chip: '', hiddenChip: true, cnt: '', rows: [], empty: empty, hiddenEmpty: false, hiddenList: true };
  }

  const rows = [];
  for (const it of explicit) rows.push(timeRow(c, it));

  if (mode !== 'after') {
    const items = slotItems(c, slotMin);
    let extra = 0;
    for (const t of items.tasks) {
      if (extra >= NOW_FIXED_MAX) break;
      rows.push(taskRow(c, t)); extra++;
    }
    for (const t of items.todos) {
      if (extra >= NOW_FIXED_MAX) break;
      if (explicitTodo.has(String(t.id))) continue;
      rows.push(todoRow(c, t)); extra++;
    }
  }

  const total = rows.length;
  let empty = '';
  if (!total) {
    empty = mode === 'before'
      ? '<b>아직 새벽</b><span class="dot">·</span>04:00 시작'
      : '<b>지금 없음</b><span class="dot">·</span>다음 <b>' + nextTxt + '</b>' + (nx == null ? ' (내일)' : '');
  }

  return {
    label: label,
    chip: mode === 'after' ? '' : chip,
    hiddenChip: mode === 'after' || !chip,
    cnt: total ? total + '개' : '',
    rows: rows,
    empty: empty,
    hiddenEmpty: total > 0,
    hiddenList: total === 0
  };
}

function renderTodos(c) {
  const todayAll = c.todos.filter(function (t) { return t.active !== false && t.todo_date === c.today; });
  const doneCnt = todayAll.filter(function (t) { return (t.status || '') === 'completed'; }).length;
  const open = todayAll.filter(function (t) { return ['pending', 'in_progress'].includes(t.status || 'pending'); });
  open.sort(function (a, b) {
    const ua = URGENCY_ORDER[a.urgency || ''] != null ? URGENCY_ORDER[a.urgency || ''] : 9;
    const ub = URGENCY_ORDER[b.urgency || ''] != null ? URGENCY_ORDER[b.urgency || ''] : 9;
    if (ua !== ub) return ua - ub;
    const da = a.due_at ? new Date(a.due_at).getTime() : Number.MAX_SAFE_INTEGER;
    const db = b.due_at ? new Date(b.due_at).getTime() : Number.MAX_SAFE_INTEGER;
    if (da !== db) return da - db;
    return String(a.created_at || '').localeCompare(String(b.created_at || ''));
  });
  const doneRows = todayAll.filter(function (t) { return (t.status || '') === 'completed'; });

  const shown = open.slice(0, TODO_MAX).map(function (t) { return todoRow(c, t); });
  for (const t of doneRows.slice(0, Math.max(0, TODO_MAX - shown.length))) shown.push(todoRow(c, t));

  return {
    cnt: todayAll.length ? doneCnt + '/' + todayAll.length : '',
    rows: shown,
    hiddenList: shown.length === 0,
    hiddenEmpty: shown.length > 0
  };
}

function addDays(dateStr, n) {
  const p = dateParts(dateStr);
  if (!p) return dateStr;
  return new Date(Date.UTC(p.y, p.m - 1, p.d) + n * 86400000).toISOString().slice(0, 10);
}

/**
 * 이번 주 캘린더 — 월~일 7칸 가로 그리드.
 * 요일 칸 머리에 요일·날짜를 쓰고, 그날 일정을 시간순으로 쌓는다(여러 날 일정은 걸친 날마다 표시).
 * 칸 하나에 너무 많이 쌓이면 WEEK_MAX_PER_DAY 개까지만 보이고 나머지는 +N 으로 알린다.
 */
const WEEK_MAX_PER_DAY = 4;

function renderWeek(c) {
  const wk = c.week || { start: c.today, end: c.today };
  const days = [];
  for (let i = 0; i < 7; i++) {
    const date = addDays(wk.start, i);
    const p = dateParts(date) || { m: 0, d: 0, dow: 0 };
    days.push({
      date: date,
      day: String(p.d),
      dow: WEEK[p.dow],
      isToday: date === c.today,
      past: date < c.today,
      items: []
    });
  }

  const evs = c.events.slice().sort(function (a, b) {
    const ta = hhmm(a.start_time), tb = hhmm(b.start_time);
    const na = ta == null ? 1440 : ta, nb = tb == null ? 1440 : tb;
    if (na !== nb) return na - nb;
    return String(a.title || '').localeCompare(String(b.title || ''));
  });

  for (const e of evs) {
    const sd = String(e.event_date || '').slice(0, 10);
    if (!sd) continue;
    const ed = String(e.end_date || sd).slice(0, 10) || sd;
    const multi = ed > sd;
    for (const d of days) {
      if (d.date < sd || d.date > ed) continue;
      d.items.push({
        time: e.start_time ? String(e.start_time).slice(0, 5) : '',
        title: String(e.title || ''),
        cont: multi && d.date !== sd
      });
    }
  }

  const cells = [];
  let total = 0;
  for (const d of days) {
    total += d.items.length;
    const shown = d.items.slice(0, WEEK_MAX_PER_DAY);
    const more = d.items.length - shown.length;
    const rows = shown.map(function (it) {
      return '<li class="we' + (it.cont ? ' cont' : '') + '">' +
        (it.time ? '<span class="wet">' + esc(it.time) + '</span>' : '') +
        '<span class="wee">' + esc(it.title) + '</span></li>';
    }).join('');
    cells.push('<div class="wday' + (d.isToday ? ' today' : '') + (d.past ? ' past' : '') + '"' +
      ' data-date="' + d.date + '">' +
      '<div class="wdh"><i>' + d.dow + '</i><b>' + d.day + '</b></div>' +
      '<ul class="wev">' + rows + (more > 0 ? '<li class="wmore">+' + more + '</li>' : '') + '</ul>' +
      '</div>');
  }

  const a = dateParts(wk.start), b = dateParts(wk.end);
  const range = a && b ? pad2(a.m) + '/' + pad2(a.d) + '–' + pad2(b.m) + '/' + pad2(b.d) : '';
  return {
    cnt: range,
    cells: cells.join(''),
    total: total
  };
}

function renderMandala(c) {
  const daily = dailyTasks(c);
  const doneAll = daily.filter(function (t) { return isDone(c, t.id); }).length;
  const pctAll = daily.length ? Math.round(doneAll / daily.length * 100) : 0;

  const tiles = [];
  const sheets = [];
  const areas = c.areas.slice(0, 8);
  let ai = 0;
  for (let i = 0; i < 9; i++) {
    if (i === 4) { tiles.push(coreTile(c, pctAll)); continue; }
    const a = areas[ai];
    tiles.push(areaTile(c, a, ai, daily));
    if (a) sheets.push(areaSheet(c, a, ai, daily));
    ai++;
  }

  return {
    cnt: pctAll + '% · ' + doneAll + '/' + daily.length,
    cells: tiles.join(''),
    sheets: sheets.join('')
  };
}

/* 가운데 完璧超人 칸 */
function coreTile(c, pct) {
  const chars = String(c.core || '完璧超人').replace(/\s/g, '').slice(0, 4);
  let cb = '';
  for (let i = 0; i < 4; i++) cb += '<span>' + esc(chars[i] || '') + '</span>';
  return '<div class="ar core"><div class="cc"><div class="cb">' + cb + '</div>' +
    '<b class="p2">' + pct + '%</b></div></div>';
}

/* 영역 한 칸 = 3×3 미니 그리드 (가운데: 영역 한자 + 오늘 달성, 주변 8칸: 세부 과업) */
function areaTile(c, a, index, daily) {
  if (!a) return '<div class="ar"><span class="mi e"></span></div>';
  const order = priorityOrder(a);
  const list = sortByPriority(daily.filter(function (t) { return String(t.area_id) === String(a.id); }), order);
  const done = list.filter(function (t) { return isDone(c, t.id); }).length;
  const color = AREA_COLORS[index % AREA_COLORS.length];
  const tasks = list.slice(0, 8);
  /* 불빛은 아직 안 했고 지난 시간대도 아닌 과업 중 우선순위가 가장 높은 하나 */
  const top = activeTask(tasks.filter(function (t) { return slotOf(t.name) >= c.curSlot; }), c);
  const topId = top ? String(top.id) : '';
  const parts = [];
  for (let p = 0; p < 9; p++) {
    if (p === 4) {
      parts.push('<button type="button" class="mi ctr" style="--c:' + color + '" data-area="' + esc(a.id) + '"' +
        ' aria-label="' + esc(a.name + ' ' + done + '/' + list.length + ' 세부 과업 열기') + '">' +
        '<b class="hz">' + esc(a.name) + '</b>' +
        '<i class="n">' + done + '/' + list.length + '</i></button>');
      continue;
    }
    const t = tasks[p < 4 ? p : p - 1];
    if (!t) { parts.push('<span class="mi e"></span>'); continue; }
    const d = isDone(c, t.id);
    const sl = slotOf(t.name);
    const ps = !d && sl < c.curSlot;
    const on = !d && !ps && topId === String(t.id);
    const pr = order ? priorityOf(order, t.name) : PRIO_NONE;
    parts.push('<button type="button" class="mi t' + (on ? ' on' : '') + (d ? ' done' : '') + (ps ? ' skip' : '') + '"' +
      ' style="--c:' + color + '"' +
      ' data-k="task" data-id="' + esc(t.id) + '" data-tid="' + esc(t.id) + '"' +
      ' data-slot="' + sl + '"' +
      ' data-xp="' + Math.round(Number(t.xp) || 0) + '"' +
      ' data-area="' + esc(a.id) + '"' + (pr === PRIO_NONE ? '' : ' data-prio="' + (pr + 1) + '"') +
      ' aria-pressed="' + (d ? 'true' : 'false') + '"' +
      ' aria-label="' + esc(a.name + ' ' + t.name + (d ? ' 완료' : '') + (ps ? ' 지난 시간대' : '') + (on ? ' 지금 우선' : '')) + '">' +
      '<span>' + esc(String(t.name || '').replace(/\s+/g, ' ').trim()) + '</span></button>');
  }
  return '<div class="ar" data-a="' + esc(a.id) + '">' + parts.join('') + '</div>';
}

function areaSheet(c, a, index, daily) {
  const color = AREA_COLORS[index % AREA_COLORS.length];
  const list = sortByPriority(daily.filter(function (t) { return String(t.area_id) === String(a.id); }), priorityOrder(a));
  const done = list.filter(function (t) { return isDone(c, t.id); }).length;
  const rows = list.map(function (t) { return taskRow(c, t); }).join('');
  return '<div class="sh" id="sh-' + esc(a.id) + '" data-area="' + esc(a.id) + '" hidden>' +
    '<div class="shTop"><span class="han big" style="--c:' + color + '">' + esc(a.name) + '</span>' +
    '<span class="shName">' + esc(a.name) + ' 과업</span>' +
    '<span class="shCnt">' + done + '/' + list.length + '</span>' +
    '<button type="button" class="shX" data-close="1" aria-label="닫기">✕</button></div>' +
    '<ul class="list sheetList">' + rows + '</ul></div>';
}

/* ---------- styles ---------- */

const CSS = [
'/* 4단 위젯: 카드는 내용 높이만큼만 차지하고, 남는 높이는 9×9 만다라트가 흡수한다 */',
':root{',
'  --bg:#0a0e14; --card:#151c26; --card2:#18202b; --line:#232e3b; --line2:#2b3644;',
'  --text:#f2f6fb; --muted:#93a2b6; --dim:#7f8fa3;',
'  --accent:#8fa4ff; --accent2:#b58cff; --good:#4fd8a4; --danger:#ff7d88;',
'  --top:max(36px,10.5vh); --gap:5px; --cpad:5px; --rgap:3px; --rh:25px; --wh:22px; --hh:14px; --agap:3px;',
'  --rfont:12.5px; --hfont:9.5px; --sfont:8.5px; --mfont:8px; --mini:18px; --w1:38px; --w2:32px; --wfont:8px;',
'}',
'html.dense{--top:max(34px,10.5vh);--gap:4px;--cpad:4px;--rgap:2px;--rh:23px;--wh:20px;--hh:13px;--agap:3px;--rfont:12px;--hfont:9px;--sfont:8px;--mfont:7.6px;--mini:16px;--w1:36px;--w2:30px;--wfont:7.8px}',
'html.denser{--top:max(32px,10.5vh);--gap:3px;--cpad:3px;--rgap:2px;--rh:20px;--wh:18px;--hh:12px;--agap:2px;--rfont:11.5px;--hfont:8.5px;--sfont:7.5px;--mfont:7.2px;--mini:14px;--w1:34px;--w2:28px;--wfont:7.4px}',
'html.ultra{--top:max(30px,10.5vh);--gap:2px;--cpad:2px;--rgap:1px;--rh:16px;--wh:17px;--hh:9px;--agap:2px;--rfont:10.5px;--hfont:8px;--sfont:7px;--mfont:6.8px;--mini:12px;--w1:36px;--w2:27px;--wfont:7px}',
'*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}',
'html,body{margin:0;padding:0;height:100%}',
'body{background:radial-gradient(120% 55% at 50% 0%,#17202c 0%,#0a0e14 58%,#080b10 100%);',
'  color:var(--text);font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI","Noto Sans KR",sans-serif;',
'  min-height:100vh;min-height:100dvh;font-size:13px;-webkit-text-size-adjust:100%;overflow:hidden;',
'  -webkit-user-select:none;user-select:none;overscroll-behavior:none}',
'[hidden]{display:none!important}',
'button{font-family:inherit;border:0;margin:0;color:inherit;background:none;padding:0;text-align:left}',
'/* 상단 --top 은 런처 시간 배지·새로고침 아이콘 자리를 비워 두는 여백이다 */',
'.wrap{max-width:520px;margin:0 auto;height:100vh;height:100dvh;min-height:100vh;min-height:100dvh;',
'  display:flex;flex-direction:column;gap:var(--gap);padding:var(--top) 7px calc(3px + env(safe-area-inset-bottom));overflow:hidden}',
'.top{flex:none;display:flex;align-items:center;gap:6px;padding:0 1px 2px;min-width:0}',
'.dt{flex:none;font-size:15px;font-weight:800;letter-spacing:.2px;font-variant-numeric:tabular-nums;line-height:1.1}',
'.dt .wd{font-size:10px;font-weight:700;color:var(--muted);margin-left:2px}',
'.stat{margin-left:auto;min-width:0;font-size:10.5px;color:#b7c4d6;white-space:nowrap;font-variant-numeric:tabular-nums;overflow:hidden;text-overflow:ellipsis}',
'.stat b{color:#fff;font-size:11.5px;font-weight:800}',
'.stat .dot{color:#55637a;margin:0 3px}',
'.track{flex:none;height:3px;background:#111823;border:1px solid #1c2531;border-radius:99px;overflow:hidden;margin:0 1px}',
'.track i{display:block;height:100%;width:0;border-radius:99px;',
'  background:linear-gradient(90deg,var(--accent),var(--accent2));transition:width .35s ease}',
'/* 최상단 목표 바 — 연간·월간·주간을 한 행 3칸으로 */',
'.goals{flex:none;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px}',
'.goal{min-width:0;display:flex;flex-direction:column;gap:1px;padding:2px 5px 3px;border-radius:8px;',
'  background:linear-gradient(180deg,#161f2a,#111925);border:1px solid var(--line);border-left-width:2px}',
'.goal .gl{font-size:8px;font-weight:800;letter-spacing:.06em;color:var(--muted);line-height:1.1}',
'.goal .gt{display:flex;align-items:baseline;gap:2px;min-width:0;font-size:var(--rfont);font-weight:800;',
'  line-height:1.15;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.goal .gt i.gm{flex:none;font-style:normal;font-size:8px;font-weight:800;color:#cfdaea;',
'  background:#22303f;border-radius:4px;padding:0 3px;line-height:10px}',
'.goal.none .gt{color:#5d6b7e;font-weight:700}',
'.goal.g-year{border-left-color:#8fa4ff}',
'.goal.g-month{border-left-color:#b58cff}',
'.goal.g-week{border-left-color:#4fd8a4}',
'html.dense .goal{padding:1px 4px 2px}',
'html.denser .goal{padding:1px 4px 2px;gap:0}',
'html.ultra .goal{padding:0 4px 1px;gap:0;border-radius:6px}',
'html.ultra .goal .gl{font-size:7px;line-height:1.05}',
'.card{flex:0 0 auto;display:flex;flex-direction:column;overflow:hidden;',
'  background:linear-gradient(180deg,var(--card),#121821);border:1px solid var(--line);',
'  border-radius:12px;padding:var(--cpad);box-shadow:0 6px 16px #00000026}',
'#secM{flex:1 1 auto;min-height:0}',
'.head{flex:none;height:var(--hh);display:flex;align-items:center;gap:5px;margin:0 1px 2px;min-width:0;overflow:hidden}',
'.label{font-size:var(--hfont);font-weight:800;letter-spacing:.08em;color:var(--accent);white-space:nowrap;flex:none}',
'.chip{flex:none;font-size:8px;font-weight:700;line-height:10px;color:#cfdaea;background:#1d2733;border:1px solid var(--line2);',
'  border-radius:5px;padding:0 3px;font-variant-numeric:tabular-nums;white-space:nowrap}',
'.cnt{margin-left:auto;min-width:0;font-size:8.5px;color:var(--muted);font-variant-numeric:tabular-nums;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
'.list{list-style:none;margin:0;padding:0;flex:0 1 auto;min-height:0;display:flex;flex-direction:column;gap:var(--rgap);overflow:hidden}',
'.row{position:relative;display:flex;align-items:center;gap:4px;flex:0 0 auto;height:var(--rh);',
'  padding:0 4px 0 3px;border-radius:7px;background:var(--card2);border-left:2px solid #2c3746;min-width:0;overflow:hidden}',
'.row:active{background:#202b38}',
'.row.u-top{border-left-color:#ff7d88}',
'.row.u-a{border-left-color:#ffc75f}',
'.row.u-b{border-left-color:#59c8f5}',
'.row.u-c{border-left-color:#8fa0b5}',
'.row.done{opacity:.55}',
'/* 지난 시간대에 남은 과업·꾹 눌러 패스한 과업은 완료와 달리 흐리게만 */',
'.row.slotpast{opacity:.46}',
'.row.skip{opacity:.4}',
'.box{flex:none;width:11px;height:11px;border-radius:3.5px;border:1.5px solid #46556b;background:#0e141c;position:relative}',
'.row.done .box{background:var(--good);border-color:var(--good)}',
'.row.done .box::after{content:"";position:absolute;left:2.5px;top:0.5px;width:3px;height:6px;',
'  border-right:1.6px solid #08110d;border-bottom:1.6px solid #08110d;transform:rotate(40deg)}',
'.main{min-width:0;flex:1;display:flex;flex-direction:column;justify-content:center}',
'.title{font-size:var(--rfont);font-weight:700;letter-spacing:-.1px;line-height:1.16;',
'  overflow:hidden;white-space:nowrap;text-overflow:ellipsis}',
'.row.done .title{opacity:.75;text-decoration:line-through}',
'.sub{font-size:var(--sfont);color:#8fa0b5;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;',
'  font-variant-numeric:tabular-nums;line-height:1.1}',
'html.denser .row .sub,html.ultra .row .sub{display:none}',
'.han{display:inline-grid;place-items:center;width:13px;height:13px;border-radius:4px;margin-right:3px;',
'  font-size:8.5px;font-weight:700;color:#0b0f14;background:var(--c,#8fa4ff);vertical-align:1px;',
'  font-family:"Noto Serif KR","HYhaeseo",serif}',
'.han.big{width:16px;height:16px;font-size:10px;margin-right:0}',
'.empty{flex:0 0 auto;height:var(--rh);display:flex;align-items:center;justify-content:center;gap:2px;',
'  font-size:10.5px;color:var(--dim);white-space:nowrap;overflow:hidden;font-variant-numeric:tabular-nums}',
'.empty b{color:#cfdaea;font-weight:800}',
'.empty .dot{color:#4a5768}',
'/* 지금 할 일 — 오늘 시간이 명시된 일정·업무 (왼쪽 시각, 지난 것은 흐리게) */',
'.row.ev{border-left-color:#3b4a60;background:#141d28}',
'.row.ev .et{flex:none;font-size:10px;font-weight:800;color:#a9b8cc;font-variant-numeric:tabular-nums;',
'  letter-spacing:-.2px;line-height:1}',
'.row.ev .title{font-weight:800}',
'.row.ev.live{border-left-color:var(--accent);background:#1a2634}',
'.row.ev.live .et{color:#e4ecf8}',
'.row.ev.past{opacity:.48}',
'html.ultra .row.ev .sub{display:none}',
'html.denser .row.ev .et,html.ultra .row.ev .et{font-size:9px}',
'/* 이번 주 캘린더 — 월~일 7칸 가로: 요일 머리 아래에 그날 일정을 시간순으로 쌓는다 */',
'#weekGrid{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:3px;min-width:0;overflow:hidden}',
'.wday{min-width:0;display:flex;flex-direction:column;gap:1px;padding:2px 2px 3px;border-radius:6px;',
'  background:#111925;border:1px solid #1b2431;overflow:hidden}',
'.wdh{display:flex;align-items:baseline;justify-content:center;gap:2px;line-height:1;padding-bottom:1px;',
'  border-bottom:1px solid #1d2733;font-variant-numeric:tabular-nums;white-space:nowrap}',
'.wdh i{font-style:normal;font-size:calc(var(--wfont) - .6px);font-weight:700;color:#8b9bb0}',
'.wdh b{font-size:calc(var(--wfont) + .6px);font-weight:800;color:#cfdaea;letter-spacing:-.3px}',
'.wday.today{background:#1c2a3c;border-color:#4c6693}',
'.wday.today .wdh{border-bottom-color:#33465f}',
'.wday.today .wdh i{color:var(--accent)}',
'.wday.today .wdh b{color:#fff}',
'.wday.past{opacity:.52}',
'.wev{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:1px;min-width:0}',
'.we{font-size:var(--wfont);font-weight:700;line-height:1.14;letter-spacing:-.2px;color:#dbe4f0;',
'  overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;min-width:0}',
'.we .wet{font-size:calc(var(--wfont) - .5px);font-weight:800;color:#9fd0ff;',
'  margin-right:2.5px;font-variant-numeric:tabular-nums;letter-spacing:0}',
'.wev .we+.we{border-top:1px solid #1c2634;padding-top:2px}',
'.we.cont .wee::before{content:"↳ ";color:#7f8fa3}',
'.wmore{font-size:calc(var(--wfont) - .6px);font-weight:800;color:#7f8fa3;line-height:1;padding-left:1px}',
'.wev:empty::after{content:"·";display:block;text-align:center;font-size:10px;line-height:1.5;color:#3d4a5c}',
'html.ultra .track{display:none}',
'/* 만다라트 9×9: 영역 3×3 안에 세부 과업 8개 + 가운데 영역 칸 */',
'.m9{flex:1 1 auto;min-height:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));',
'  grid-template-rows:repeat(3,minmax(0,1fr));gap:var(--agap)}',
'.ar{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));grid-template-rows:repeat(3,minmax(0,1fr));',
'  gap:1px;min-width:0;min-height:0;padding:1px;border-radius:6px;background:#0e141c;',
'  border:1px solid var(--line);overflow:hidden}',
'.mi{min-width:0;min-height:0;overflow:hidden;border-radius:3px;background:#151d27;color:#8d9db1;',
'  font-size:var(--mfont);font-weight:700;line-height:1.06;padding:1px;display:flex;align-items:center;justify-content:center;',
'  text-align:center;word-break:keep-all;overflow-wrap:anywhere;letter-spacing:-.2px}',
'.mi>span{display:block;max-width:100%;max-height:2.15em;overflow:hidden;word-break:break-all;text-align:center}',
'/* 칸이 낮을 때는 한 줄로 보여 준다(두 줄이 안 들어가면 글자가 잘리는 대신 말줄임) */',
'html.m1 .mi>span{max-height:1.3em;white-space:nowrap;text-overflow:ellipsis;word-break:keep-all;line-height:1.2}',
'html.m1 .mi{line-height:1.15}',
'html.m1 .mi.ctr{flex-direction:row;gap:1px}',
'/* 지난 시간대(자동 패스) 칸 = 아직 안 했지만 시간이 지나 어둡게 */',
'.mi.skip{background:#0c1119;color:#4a5768;font-weight:700}',
'/* 완료한 과업은 까맣게 꺼진다(빈 칸처럼 보이게) */',
'.mi.done{background:#0a0f16;color:#2c3745;font-weight:700}',
'/* 지금 켜진 칸 = 그 분야에서 아직 안 한 과업 중 가장 우선순위가 높은 하나 */',
'.mi.on{background:var(--c,#8fa4ff);color:#07111a;font-weight:800;box-shadow:0 0 6px -1px var(--c,#8fa4ff)}',
'.mi.e{background:#10161e}',
'.mi.ctr{flex-direction:column;justify-content:center;gap:0;background:#1a2330;border:1px solid var(--c,#3c4a5e);padding:0}',
'.mi.ctr .hz{font-family:"Noto Serif KR","HYhaeseo",serif;font-size:calc(var(--mfont) + 1.5px);line-height:.95;color:var(--c,#8fa4ff)}',
'.mi.ctr .n{font-style:normal;font-size:calc(var(--mfont) - .3px);color:#cfdaea;line-height:1}',
'.ar.core{background:linear-gradient(150deg,#2b2452,#1a2233 70%);border-color:#3c3a6e;display:flex;align-items:center;justify-content:center}',
'.cc{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:1px}',
'.cc .cb{display:grid;grid-template-columns:auto auto;column-gap:1px;line-height:1;font-weight:700;',
'  font-family:"Noto Serif KR","HYhaeseo",serif;font-size:calc(var(--mfont) + 1px);color:#e9e4ff;text-align:center}',
'.cc .p2{font-size:calc(var(--mfont) + 1.5px);font-weight:900;color:#fff;line-height:1;font-variant-numeric:tabular-nums}',
'@media (min-height:520px){.m9{--mfont:8px}}',
'@media (min-height:700px){.m9{--mfont:9px}}',
'/* 영역 시트 */',
'.sheetWrap{position:fixed;inset:0;z-index:30;background:#050810cc;display:flex;align-items:flex-end}',
'.sh{width:100%;max-height:86vh;overflow:auto;background:linear-gradient(180deg,#18202c,#111823);',
'  border-top:1px solid #33415a;border-radius:14px 14px 0 0;padding:7px 8px calc(8px + env(safe-area-inset-bottom))}',
'.shTop{display:flex;align-items:center;gap:5px;margin-bottom:5px}',
'.shName{font-size:11px;font-weight:800;white-space:nowrap}',
'.shCnt{font-size:10px;color:var(--muted);font-variant-numeric:tabular-nums}',
'.shX{margin-left:auto;width:20px;height:20px;border-radius:50%;background:#26313f;color:#cfdaea;',
'  display:grid;place-items:center;font-size:11px}',
'.sheetList{overflow:visible}',
'.sheetList .row{flex:none;min-height:26px;height:auto}',
'.toast{position:fixed;left:50%;bottom:12px;transform:translate(-50%,20px);z-index:40;opacity:0;',
'  padding:6px 12px;border-radius:99px;background:#e8eef7;color:#0a0e16;font-size:11.5px;font-weight:800;',
'  transition:opacity .18s ease,transform .18s ease;pointer-events:none;white-space:nowrap}',
'.toast.show{opacity:1;transform:translate(-50%,0)}',
'body.err{display:grid;place-items:center;min-height:100dvh;padding:14px;overflow:auto}',
'.errbox{max-width:420px;width:100%;background:linear-gradient(180deg,var(--card),#121821);',
'  border:1px solid #5a2230;border-radius:13px;padding:12px 13px}',
'.errbox .t{font-size:10px;letter-spacing:.16em;font-weight:800;color:var(--danger)}',
'.errbox .m{margin-top:6px;font-size:12.5px;line-height:1.5;color:#e8eef7;word-break:break-word}',
'.errbox .m b{color:#fff}',
'.errbox button{margin-top:10px;border:0;border-radius:9px;padding:7px 13px;font-size:12px;font-weight:800;',
'  color:#0a0e16;background:linear-gradient(90deg,var(--accent),var(--accent2))}'
].join('\n');

/* ---------- client script ---------- */

const CLIENT_SCRIPT = [
'(function(){',
'  "use strict";',
'  var app=document.getElementById("app");',
'  if(!app) return;',
'  var html=document.documentElement;',
'  var statEl=document.getElementById("kStat");',
'  var barEl=document.getElementById("bar");',
'  var mCnt=document.getElementById("mCnt");',
'  var toastEl=document.getElementById("toast");',
'  var sheetWrap=document.getElementById("sheetWrap");',
'  var S={done:+app.getAttribute("data-done")||0,total:+app.getAttribute("data-total")||0,xp:+app.getAttribute("data-xp")||0};',
'  var busy={};',
'  var KEY=(function(){var m=/[?&]key=([^&]*)/.exec(location.search);return m?decodeURIComponent(m[1]):"";})();',
'  var ENDPOINT="/api/widget/toggle";',
'  var toastT=null;',
'  /* 시간대 자동 넘김: 지난 시간대 칸은 어둡게, 불빛은 남은 시간대 중 최우선 하나에만 */',
'  var today=app.getAttribute("data-today")||"";',
'  var curSlot=parseInt(app.getAttribute("data-curslot"),10);if(!(curSlot>=0))curSlot=0;',
'  var skipKey="mandala_widget_skip_"+today;',
'  var skipped={};',
'  try{var rawSkip=localStorage.getItem(skipKey);if(rawSkip){var oSkip=JSON.parse(rawSkip);if(oSkip&&typeof oSkip==="object")skipped=oSkip;}}catch(e){}',
'  function saveSkip(){try{localStorage.setItem(skipKey,JSON.stringify(skipped));}catch(e){}}',
'  function slotNum(el){var v=parseInt(el.getAttribute("data-slot"),10);return v>=0&&v<90?v:99;}',
'',
'  function fmt(n){n=Math.round(+n||0);return String(n).replace(/\\B(?=(\\d{3})+(?!\\d))/g,",");}',
'  function each(sel,fn){var a=document.querySelectorAll(sel);for(var i=0;i<a.length;i++)fn(a[i]);}',
'  function toast(msg){',
'    if(!toastEl)return;',
'    toastEl.textContent=msg;toastEl.className="toast show";',
'    clearTimeout(toastT);toastT=setTimeout(function(){toastEl.className="toast";},1300);',
'  }',
'  function pctDone(){return S.total?Math.round(S.done/S.total*100):0;}',
'  function paintStat(){',
'    if(statEl) statEl.innerHTML="<b>"+S.done+"/"+S.total+"</b><span class=dot>·</span><b>"+fmt(S.xp)+" XP</b>";',
'    if(barEl) barEl.style.width=pctDone()+"%";',
'    if(mCnt) mCnt.textContent=pctDone()+"% · "+S.done+"/"+S.total;',
'    var cp=document.querySelector(".cc .p2");',
'    if(cp) cp.textContent=pctDone()+"%";',
'  }',
'  function paintTodoCnt(){',
'    var el=document.getElementById("todoCnt");',
'    if(!el)return;',
'    var rows=document.querySelectorAll("#todoList .row");',
'    if(!rows.length)return;',
'    var all=S.todoAll||rows.length,done=0;',
'    for(var i=0;i<rows.length;i++) if(rows[i].className.indexOf("done")>=0) done++;',
'    el.textContent=done+"/"+all;',
'  }',
'  function rowsOf(k,id){return document.querySelectorAll(\'[data-k="\'+k+\'"][data-id="\'+id+\'"]\');}',
'  function setRow(el,done){',
'    if(done){ if(el.className.indexOf("done")<0) el.className+=" done"; }',
'    else { el.className=el.className.replace(/\\s*done/g,""); }',
'    el.setAttribute("aria-pressed",done?"true":"false");',
'  }',
'  /* 한 분야를 다시 그린다: 완료 칸은 까맣게, 지난 시간대·꾹 눌러 패스한 칸은 어둡게,',
'     남은 칸 중 가장 앞 순위 하나만 색으로 켠다. */',
'  function paintArea(aid){',
'    var ar=document.querySelector(\'.ar[data-a="\'+aid+\'"]\');',
'    if(!ar)return;',
'    var ts=ar.querySelectorAll(".mi[data-k]"),d=0,on=null,best=9999;',
'    for(var i=0;i<ts.length;i++){',
'      var el=ts[i],id=el.getAttribute("data-id")||"";',
'      var done=el.className.indexOf("done")>=0;',
'      var skip=!done&&(!!skipped[id]||slotNum(el)<curSlot);',
'      if(skip&&el.className.indexOf("skip")<0)el.className+=" skip";',
'      if(!skip&&el.className.indexOf("skip")>=0)el.className=el.className.replace(/\\s*skip/g,"");',
'      if(done){d++;continue;}',
'      if(skip)continue;',
'      var p=parseInt(el.getAttribute("data-prio"),10);',
'      if(!(p>=0))p=9999;',
'      if(p<best){best=p;on=el;}',
'    }',
'    for(var j=0;j<ts.length;j++){ if(ts[j]!==on && ts[j].classList && ts[j].classList.remove) ts[j].classList.remove("on"); }',
'    if(on && on.classList && on.classList.add) on.classList.add("on");',
'    var n=ar.querySelector(".ctr .n");',
'    if(n) n.textContent=d+"/"+ts.length;',
'    var sh=document.getElementById("sh-"+aid),sc=sh?sh.querySelector(".shCnt"):null;',
'    if(sc) sc.textContent=d+"/"+ts.length;',
'    paintSheet(aid);',
'  }',
'  /* 분야 시트의 항목도 같은 규칙으로 어둡게·패스 표시를 맞춘다 */',
'  function paintSheet(aid){',
'    var sh=document.getElementById("sh-"+aid);',
'    if(!sh)return;',
'    var rows=sh.querySelectorAll(".row[data-tid]");',
'    for(var i=0;i<rows.length;i++){',
'      var r=rows[i],id=r.getAttribute("data-id")||"";',
'      var done=r.className.indexOf("done")>=0;',
'      var skip=!done&&(!!skipped[id]||slotNum(r)<curSlot);',
'      if(skip&&r.className.indexOf("skip")<0)r.className+=" skip";',
'      if(!skip&&r.className.indexOf("skip")>=0)r.className=r.className.replace(/\\s*skip/g,"");',
'    }',
'  }',
'  /* 꾹 누르기(롱프레스) = 완료 대신 오늘 하루만 패스/패스 해제 (localStorage) */',
'  var LPMS=500,supClick=false,supT=null,lpT=null,lpEl=null,lpX=0,lpY=0,lpId="";',
'  function lpTarget(t){return t&&t.closest?t.closest("[data-tid]"):null;}',
'  function lpEnd(){if(lpT){clearTimeout(lpT);lpT=null;}lpEl=null;}',
'  function lpStart(el,x,y){',
'    lpEnd();',
'    if(!el||el.getAttribute("data-k")!=="task")return;',
'    lpEl=el;lpX=x||0;lpY=y||0;lpId=el.getAttribute("data-id")||"";',
'    lpT=setTimeout(function(){',
'      lpT=null;supClick=true;',
'      if(supT)clearTimeout(supT);',
'      supT=setTimeout(function(){supClick=false;},1200);',
'      toggleSkip(lpId,lpEl);',
'    },LPMS);',
'  }',
'  function areaOf(el){',
'    if(!el)return "";',
'    var a=el.getAttribute?el.getAttribute("data-area"):"";',
'    if(a)return a;',
'    var sh=el.closest?el.closest(".sh"):null;',
'    return sh?(sh.getAttribute("data-area")||""):"";',
'  }',
'  function toggleSkip(id,el){',
'    if(!id)return;',
'    var now=!skipped[id];',
'    if(now)skipped[id]=1;else delete skipped[id];',
'    saveSkip();',
'    try{if(navigator.vibrate)navigator.vibrate(20);}catch(e){}',
'    var aid=areaOf(el)||areaOf(document.querySelector(\'.mi[data-id="\'+id+\'"]\'));',
'    if(aid)paintArea(aid);',
'    toast(now?"패스 · 다음 과업":"패스 해제");',
'  }',
'  if(window.PointerEvent){',
'    document.addEventListener("pointerdown",function(ev){if(ev.button&&ev.button!==0)return;var el=lpTarget(ev.target);if(el)lpStart(el,ev.clientX,ev.clientY);},true);',
'    document.addEventListener("pointermove",function(ev){if(!lpT)return;if(Math.abs((ev.clientX||0)-lpX)>8||Math.abs((ev.clientY||0)-lpY)>8)lpEnd();},true);',
'    document.addEventListener("pointerup",lpEnd,true);',
'    document.addEventListener("pointercancel",lpEnd,true);',
'  }else{',
'    document.addEventListener("touchstart",function(ev){var tp=ev.touches&&ev.touches[0];if(!tp)return;lpStart(lpTarget(ev.target),tp.clientX,tp.clientY);},true);',
'    document.addEventListener("touchmove",function(ev){if(!lpT)return;var tp=ev.touches&&ev.touches[0];if(!tp)return;if(Math.abs(tp.clientX-lpX)>10||Math.abs(tp.clientY-lpY)>10)lpEnd();},true);',
'    document.addEventListener("touchend",lpEnd,true);',
'    document.addEventListener("touchcancel",lpEnd,true);',
'  }',
'  /* 롱프레스로 패스한 직후의 click 은 완료 토글로 가지 않게 막는다 */',
'  document.addEventListener("click",function(ev){',
'    if(!supClick)return;',
'    supClick=false;if(supT){clearTimeout(supT);supT=null;}',
'    var el=lpTarget(ev.target);',
'    if(el&&(el.getAttribute("data-id")||"")===lpId){ev.preventDefault();ev.stopPropagation();}',
'  },true);',
'  document.addEventListener("contextmenu",function(ev){',
'    if(lpTarget(ev.target))ev.preventDefault();',
'  },true);',
'  each(".ar[data-a]",function(x){paintArea(x.getAttribute("data-a"));});',
'  function delta(k,done,xp,area){',
'    var sign=done?1:-1;',
'    if(k==="task") S.done+=sign;',
'    S.xp+=sign*xp;',
'    paintStat();',
'    if(k==="task"&&area) paintArea(area);',
'    if(k!=="task") paintTodoCnt();',
'  }',
'  function toggle(li){',
'    var k=li.getAttribute("data-k"),id=li.getAttribute("data-id");',
'    if(!k||!id)return;',
'    var guard=k+":"+id;',
'    if(busy[guard])return;',
'    var wasDone=li.className.indexOf("done")>=0;',
'    var next=!wasDone;',
'    var xp=+li.getAttribute("data-xp")||0;',
'    var area=li.getAttribute("data-area")||"";',
'    var prev=li.getAttribute("data-prev")||"in_progress";',
'    var list=rowsOf(k,id);',
'    for(var i=0;i<list.length;i++) setRow(list[i],next);',
'    delta(k,next,xp,area);',
'    busy[guard]=1;',
'    var body=k==="task"?{type:"task",taskId:id,completed:next}',
'                        :{type:"todo",id:id,completed:next,prevStatus:prev};',
'    post(body).then(function(j){',
'      delete busy[guard];',
'      if(j && typeof j.xpDelta==="number" && j.xpDelta!==(next?xp:-xp)){',
'        S.xp+=j.xpDelta-(next?xp:-xp);paintStat();',
'      }',
'      toast(next?("완료 · +"+xp+" XP"):"완료 취소");',
'    })["catch"](function(){',
'      delete busy[guard];',
'      for(var i2=0;i2<list.length;i2++) setRow(list[i2],wasDone);',
'      delta(k,!next,xp,area);',
'      toast("저장 실패 · 다시 시도");',
'    });',
'  }',
'  function post(body){',
'    return fetch(ENDPOINT+"?key="+encodeURIComponent(KEY),{',
'      method:"POST",cache:"no-store",',
'      headers:{"Content-Type":"application/json"},',
'      body:JSON.stringify(body)',
'    }).then(function(r){',
'      return r.json().then(function(j){',
'        if(!r.ok||!j||j.ok!==true) throw new Error((j&&j.error)||("HTTP "+r.status));',
'        return j;',
'      });',
'    });',
'  }',
'  function openSheet(aid){',
'    var sh=document.getElementById("sh-"+aid);',
'    if(!sh||!sheetWrap)return;',
'    each(".sh",function(x){x.hidden=true;});',
'    sh.hidden=false;',
'    sheetWrap.hidden=false;',
'  }',
'  function closeSheet(){',
'    if(!sheetWrap)return;',
'    sheetWrap.hidden=true;',
'    each(".sh",function(x){x.hidden=true;});',
'  }',
'  document.addEventListener("click",function(ev){',
'    var t=ev.target;',
'    if(!t||!t.closest)return;',
'    if(t.closest("[data-close]")){ev.preventDefault();closeSheet();return;}',
'    var row=t.closest("[data-k]");',
'    if(row){ev.preventDefault();toggle(row);return;}',
'    var ctr=t.closest(".mi.ctr");',
'    if(ctr){ev.preventDefault();openSheet(ctr.getAttribute("data-area"));return;}',
'    if(sheetWrap&&!sheetWrap.hidden&&t===sheetWrap){closeSheet();}',
'  },false);',
'  document.addEventListener("keydown",function(ev){',
'    if(ev.key==="Escape"){closeSheet();return;}',
'    if(ev.key==="Enter"||ev.key===" "){',
'      var row=ev.target&&ev.target.closest?ev.target.closest("[data-k]"):null;',
'      if(row){ev.preventDefault();toggle(row);}',
'    }',
'  },false);',
'',
'  /* ---- 높이 맞춤: 네 섹션은 항상 남기고, 넘칠 때만 To-do·지금 할 일을 줄인다 ---- */',
'  var nowList=document.getElementById("nowList"),todoList=document.getElementById("todoList");',
'  var m9=document.getElementById("m9");',
'  var MIN_TODO=3;',
'  function kids(el){return el?[].slice.call(el.children):[];}',
'  function shown(el){return kids(el).filter(function(x){return !x.hidden;});}',
'  function cssNum(n){return parseFloat(getComputedStyle(html).getPropertyValue(n))||0;}',
'  function tight(floor){',
'    if(!m9)return false;',
'    /* 카드는 내용 높이로만 커지고 남는 높이는 만다라트가 받는다. 만다라트가 9줄을 그릴 높이를',
'       갖지 못하거나 칸 안의 글자가 잘리면(= 다른 섹션이 자리를 다 먹으면) 넘친 상태다. */',
'    tuneFont();',
'    var cs=getComputedStyle(app);',
'    var av=app.clientHeight-(parseFloat(cs.paddingTop)||0)-(parseFloat(cs.paddingBottom)||0);',
'    var need=Math.max(9*cssNum("--mini")+2*cssNum("--agap")+8,av*(floor||0.40));',
'    if(m9.getBoundingClientRect().height+0.5<need) return true;',
'    return clippedCells()>0;',
'  }',
'  /* 만다라트 칸 안에서 글자가 잘리는 칸 수(테두리·줄상자 반올림 2px은 넘긴다) */',
'  function clippedCells(){',
'    if(!m9)return 0;',
'    var a=m9.querySelectorAll(".mi"),n=0;',
'    for(var i=0;i<a.length;i++){if(a[i].scrollHeight>a[i].clientHeight+2)n++;}',
'    return n;',
'  }',
'  /* 지금 할 일 목록에서 숨길 수 있는 것은 고정 만다라 과업뿐이다. 오늘 시간이 명시된 일정·업무',
'     (data-pin=1)는 폭이 모자라도 잘리지 않게 남긴다. */',
'  function dropNow(n){',
'    for(var i=n.length-1;i>=0;i--){',
'      if(n[i].getAttribute("data-pin")!=="1"){n[i].hidden=true;return true;}',
'    }',
'    return false;',
'  }',
'  var turn=0;',
'  /* 이번 주 캘린더는 월~일 7칸 그리드로 항상 남긴다(일정을 숨기지 않는다). 높이가 모자라면',
'     To-do를 먼저 줄이고, 그다음 지금 할 일의 고정 과업을 줄인다. */',
'  function dropOne(tMin){',
'    var t=shown(todoList),n=shown(nowList);',
'    if(t.length>tMin){t[t.length-1].hidden=true;return true;}',
'    if(dropNow(n)) return true;',
'    return false;',
'  }',
'  function resetRows(){',
'    var a=[].concat(kids(nowList),kids(todoList));',
'    for(var i=0;i<a.length;i++) a[i].hidden=false;',
'  }',
'  function fitLevel(tMin,floor){',
'    turn=0;',
'    for(var g=0;g<80&&tight(floor);g++){if(!dropOne(tMin))break;}',
'    return !tight(floor);',
'  }',
'  function tuneFont(){',
'    if(!m9)return;',
'    var row=(m9.getBoundingClientRect().height-2*cssNum("--agap")-6)/9;',
'    var f=Math.max(6,Math.min(9,row*0.38));',
'    m9.style.setProperty("--mfont",f.toFixed(1)+"px");',
'    /* 칸 높이가 두 줄을 담지 못하면 과업 이름을 한 줄(말줄임)으로 보여 준다 */',
'    if(row<17) html.classList.add("m1"); else html.classList.remove("m1");',
'  }',
'  /* 글자를 작게 만드는 것보다 만다라트 몫을 줄이는 쪽을 먼저 시도해 읽기 좋은 크기를 지킨다. */',
'  var FLOORS=[0.40,0.33,0.27,0.22];',
'  /* 아주 작은 위젯: To-do를 1개까지 줄이고 만다라트 몫도 낮춘다(캘린더는 그대로 둔다) */',
'  var SMALL_FLOORS=[0.22,0.16];',
'  function syncCount(){',
'    var el=document.getElementById("nowCnt");',
'    if(!el)return;',
'    var c=shown(nowList).length;',
'    el.textContent=c?c+"개":"";',
'    el.hidden=!c;',
'  }',
'  /* 어떤 밀도·몫으로 맞췄는지 html[data-fit] 에 남긴다(점검용) */',
'  function finish(level,floor){',
'    html.setAttribute("data-fit",(level||"base")+":"+floor);',
'    tuneFont();syncCount();',
'  }',
'  function fit(){',
'    var levels=["","dense","denser","ultra"];',
'    for(var i=0;i<levels.length;i++){',
'      for(var j=0;j<FLOORS.length;j++){',
'        html.className=levels[i];',
'        resetRows();',
'        if(fitLevel(MIN_TODO,FLOORS[j])){finish(levels[i],FLOORS[j]);return;}',
'      }',
'    }',
'    html.className="ultra";',
'    for(var k=0;k<SMALL_FLOORS.length;k++){',
'      resetRows();',
'      if(fitLevel(1,SMALL_FLOORS[k])){finish("ultra+",SMALL_FLOORS[k]);return;}',
'    }',
'    resetRows();',
'    fitLevel(1,0.14);',
'    if(window.scrollY)window.scrollTo(0,0);',
'    finish("ultra-min",0.14);',
'  }',
'  S.todoAll=(function(){var a=document.querySelectorAll("#todoList .row");var d=0;',
'    for(var i=0;i<a.length;i++) if(a[i].className.indexOf("done")>=0) d++;',
'    S.todoDone=d;return a.length;})();',
'  paintTodoCnt();',
'  window.addEventListener("resize",fit);',
'  window.addEventListener("orientationchange",fit);',
'  setTimeout(fit,0);setTimeout(fit,80);setTimeout(fit,320);',
'  if(document.fonts&&document.fonts.ready){document.fonts.ready.then(fit)["catch"](function(){});}',
'})();'
].join('\n');

/* ---------- pages ---------- */

function head(title) {
  return '<!doctype html>\n<html lang="ko">\n<head>\n<meta charset="utf-8">\n' +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">\n' +
    '<meta name="theme-color" content="#0a0e14">\n' +
    '<meta name="referrer" content="no-referrer">\n' +
    '<meta name="robots" content="noindex,nofollow">\n' +
    '<title>' + title + '</title>\n<style>\n' + CSS + '\n</style>\n</head>\n';
}

function widgetHtml(c) {
  const top = renderTop(c);
  const goals = renderGoals(c);
  const now = renderNow(c);
  const todos = renderTodos(c);
  const week = renderWeek(c);
  const mandala = renderMandala(c);

  return head('MANDALA · 지금') +
    '<body>\n<main class="wrap" id="app" data-done="' + top.done + '" data-total="' + top.total + '" data-xp="' + top.xp + '"' +
    ' data-today="' + esc(c.today) + '" data-curslot="' + c.curSlot + '">\n' +
    '  <header class="top">\n' +
    '    <div class="dt"><span id="kDate">' + top.date + '</span><span class="wd" id="kDow">' + top.dow + '</span></div>\n' +
    '    <div class="stat" id="kStat"><b>' + top.done + '/' + top.total + '</b><span class="dot">·</span><b>' + fmtNum(top.xp) + ' XP</b></div>\n' +
    '  </header>\n' +
    '  <div class="track"><i id="bar" style="width:' + top.pct + '%"></i></div>\n' +
    '\n' +
    '  <section class="goals" id="goals" aria-label="연간·월간·주간 목표">' + goals.cells + '</section>\n' +
    '\n' +
    '  <section class="card" id="secNow">\n' +
    '    <div class="head">\n' +
    '      <span class="label" id="nowLabel">' + esc(now.label) + '</span>\n' +
    '      <span class="chip" id="nowSlotTag"' + (now.hiddenChip ? ' hidden' : '') + '>' + esc(now.chip) + '</span>\n' +
    '      <span class="cnt" id="nowCnt">' + esc(now.cnt) + '</span>\n' +
    '    </div>\n' +
    '    <ul class="list" id="nowList"' + (now.hiddenList ? ' hidden' : '') + '>' + now.rows.join('') + '</ul>\n' +
    '    <div class="empty" id="nowEmpty"' + (now.hiddenEmpty ? ' hidden' : '') + '>' + now.empty + '</div>\n' +
    '  </section>\n' +
    '\n' +
    '  <section class="card" id="secTodo">\n' +
    '    <div class="head">\n' +
    '      <span class="label">오늘 To-do</span>\n' +
    '      <span class="cnt" id="todoCnt">' + esc(todos.cnt) + '</span>\n' +
    '    </div>\n' +
    '    <ul class="list" id="todoList"' + (todos.hiddenList ? ' hidden' : '') + '>' + todos.rows.join('') + '</ul>\n' +
    '    <div class="empty" id="todoEmpty"' + (todos.hiddenEmpty ? ' hidden' : '') + '>오늘 To-do 없음</div>\n' +
    '  </section>\n' +
    '\n' +
    '  <section class="card" id="secWeek">\n' +
    '    <div class="head">\n' +
    '      <span class="label">이번 주 캘린더</span>\n' +
    '      <span class="cnt" id="weekCnt">' + esc(week.cnt) + '</span>\n' +
    '    </div>\n' +
    '    <div id="weekGrid">' + week.cells + '</div>\n' +
    '  </section>\n' +
    '\n' +
    '  <section class="card" id="secM">\n' +
    '    <div class="head">\n' +
    '      <span class="label">만다라트</span>\n' +
    '      <span class="cnt" id="mCnt">' + esc(mandala.cnt) + '</span>\n' +
    '    </div>\n' +
    '    <div class="m9" id="m9">' + mandala.cells + '</div>\n' +
    '  </section>\n' +
    '</main>\n' +
    '<div class="sheetWrap" id="sheetWrap" hidden>' + mandala.sheets + '</div>\n' +
    '<div class="toast" id="toast"></div>\n' +
    '<script>\n' + CLIENT_SCRIPT + '\n</script>\n' +
    '</body>\n</html>\n';
}

function errorHtml(status, title, message) {
  return head('MANDALA · 위젯') +
    '<body class="err">\n<div class="errbox">\n' +
    '  <div class="t">MANDALA · ' + status + '</div>\n' +
    '  <div class="m"><b>' + esc(title) + '</b><br>' + message + '</div>\n' +
    '  <button type="button" onclick="location.reload()">다시 시도</button>\n' +
    '</div>\n</body>\n</html>\n';
}

/* ---------- handler ---------- */

module.exports = async function handler(req, res) {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const method = String((req && req.method) || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    return res.status(405).send(errorHtml(405, '지원하지 않는 요청입니다', 'GET 요청만 사용할 수 있습니다.'));
  }

  const cfg = getConfig();
  if (!cfg.widgetKey) {
    return res.status(500).send(errorHtml(500, '위젯 키가 서버에 없습니다',
      'Vercel 환경변수 <b>WIDGET_KEY</b> 를 설정한 뒤 다시 배포해 주세요.'));
  }
  if (!cfg.serviceKey) {
    return res.status(500).send(errorHtml(500, '데이터베이스 키가 서버에 없습니다',
      'Vercel 환경변수 <b>SUPABASE_SERVICE_ROLE_KEY</b> 를 설정한 뒤 다시 배포해 주세요.'));
  }

  const verdict = checkKey(req);
  if (verdict === 'missing_config') {
    return res.status(500).send(errorHtml(500, '위젯 설정이 비어 있습니다',
      'Vercel 환경변수 <b>WIDGET_KEY</b> / <b>SUPABASE_SERVICE_ROLE_KEY</b> 를 확인해 주세요.'));
  }
  if (verdict === 'invalid') {
    return res.status(401).send(errorHtml(401, '위젯 키가 올바르지 않습니다',
      'URL의 <b>key</b> 값을 확인해 주세요.'));
  }

  try {
    const data = await fetchWidgetData();
    const ctx = buildCtx(data);
    const html = widgetHtml(ctx);
    if (method === 'HEAD') {
      res.setHeader('Content-Length', Buffer.byteLength(html));
      return res.status(200).end();
    }
    return res.status(200).send(html);
  } catch (e) {
    console.error('[api/widget-html] failed:', (e && e.message) || e);
    return res.status(502).send(errorHtml(502, '오늘 기록을 불러오지 못했습니다',
      '데이터베이스 응답이 없습니다. 잠시 후 새로고침해 주세요.'));
  }
};
