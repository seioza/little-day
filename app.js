(function () {
  'use strict';

  const STORAGE_KEY = 'little-day-diary-v2';
  const LEGACY_STORAGE_KEY = 'little-day-progress-v1';
  const BIRTH_DATE = new Date(2026, 7, 25);
  const tabsEl = document.getElementById('tabs');
  const panelsEl = document.getElementById('panels');
  const toastEl = document.getElementById('toast');
  const todayEl = document.getElementById('today');
  const ageEl = document.getElementById('baby-age');
  const dateInput = document.getElementById('day-picker');
  const historyList = document.getElementById('history-list');
  const historySummary = document.getElementById('history-summary');
  const sleepList = document.getElementById('sleep-list');
  const sleepTotalEl = document.getElementById('sleep-total');
  const syncStatus = document.getElementById('sync-status');
  const loginForm = document.getElementById('login-form');
  const signOutButton = document.getElementById('sign-out');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const tabs = [];
  const panels = [];
  const celebrated = new Set();
  const pendingDayTimers = new Map();
  let toastTimer = null;
  let selectedDate = todayKey();
  let state;
  let store = loadStore();
  let editorActivityId = null;
  let editorVariants = [];
  let editorVariantIndex = 0;
  let supabaseClient = null;
  let currentUser = null;
  let cloudReady = false;
  let syncingUserId = null;
  let syncTimer = null;

  function localDateKey(date) {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function todayKey() {
    return localDateKey(new Date());
  }

  function dateFromKey(key) {
    const parts = String(key).split('-').map(Number);
    return new Date(parts[0], parts[1] - 1, parts[2]);
  }

  function addDays(key, amount) {
    const date = dateFromKey(key);
    date.setDate(date.getDate() + amount);
    return localDateKey(date);
  }

  function dateLabel(key, options) {
    return new Intl.DateTimeFormat('ru-RU', options || {
      weekday: 'long', day: 'numeric', month: 'long'
    }).format(dateFromKey(key));
  }

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pluralWord(count, one, few, many) {
    const lastTwo = count % 100;
    const last = count % 10;
    if (lastTwo >= 11 && lastTwo <= 14) return many;
    if (last === 1) return one;
    if (last >= 2 && last <= 4) return few;
    return many;
  }

  function defaultDayRecord() {
    return {
      checked: {},
      sleeps: [],
      variantSelections: {},
      dayStart: '',
      dayEnd: '',
      updatedAt: new Date(0).toISOString()
    };
  }

  function normalizeDayRecord(value) {
    const record = value && typeof value === 'object' ? value : {};
    return {
      checked: record.checked && typeof record.checked === 'object' ? record.checked : {},
      sleeps: Array.isArray(record.sleeps) ? record.sleeps : [],
      variantSelections: record.variantSelections && typeof record.variantSelections === 'object' ? record.variantSelections : {},
      dayStart: record.dayStart || '',
      dayEnd: record.dayEnd || '',
      updatedAt: record.updatedAt || new Date(0).toISOString()
    };
  }

  function loadStore() {
    const fresh = { version: 2, startDate: todayKey(), days: {}, variants: {}, fullVariantLists: {} };
    try {
      const parsed = JSON.parse(window.localStorage.getItem(STORAGE_KEY) || 'null');
      if (parsed && parsed.version === 2) {
        fresh.startDate = parsed.startDate || fresh.startDate;
        fresh.days = parsed.days && typeof parsed.days === 'object' ? parsed.days : {};
        fresh.variants = parsed.variants && typeof parsed.variants === 'object' ? parsed.variants : {};
        fresh.fullVariantLists = parsed.fullVariantLists && typeof parsed.fullVariantLists === 'object' ? parsed.fullVariantLists : {};
        fresh.settingsUpdatedAt = parsed.settingsUpdatedAt;
      }
    } catch (error) {
      // The diary remains usable for this visit if browser storage is unavailable.
    }

    try {
      const legacy = JSON.parse(window.localStorage.getItem(LEGACY_STORAGE_KEY) || 'null');
      if (legacy && legacy.date && legacy.checked && !fresh.days[legacy.date]) {
        fresh.days[legacy.date] = normalizeDayRecord({ checked: legacy.checked });
        if (legacy.date < fresh.startDate) fresh.startDate = legacy.date;
      }
    } catch (error) {
      // Ignore old or damaged data.
    }
    return fresh;
  }

  function saveLocal() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (error) {
      setSyncText('Не удалось сохранить в этом браузере');
    }
  }

  function ensureDay(key) {
    if (!store.days[key]) store.days[key] = defaultDayRecord();
    store.days[key] = normalizeDayRecord(store.days[key]);
    return store.days[key];
  }

  function activityById(id) {
    for (const block of DAY) {
      const activity = block.activities.find((item) => item.id === id);
      if (activity) return activity;
    }
    return null;
  }

  function getBuiltInVariants(activityId) {
    const variants = window.TEXT_VARIANTS && window.TEXT_VARIANTS[activityId];
    if (Array.isArray(variants) && variants.length) {
      return variants.map((variant, index) => ({
        id: variant.id || `${activityId}-built-in-${index + 1}`,
        name: variant.name || `Вариант ${index + 1}`,
        text: variant.text || '',
        builtIn: true
      }));
    }
    const activity = activityById(activityId);
    return [{
      id: `${activityId}-built-in-1`,
      name: 'Основной текст',
      text: activity && Array.isArray(activity.poem) ? activity.poem.join('\n') : '',
      builtIn: true
    }];
  }

  function getVariants(activityId) {
    const builtIn = getBuiltInVariants(activityId);
    const saved = store.variants[activityId];
    if (!Array.isArray(saved) || !saved.length) return builtIn;
    if (store.fullVariantLists && store.fullVariantLists[activityId]) {
      return saved.map((variant, index) => ({
        id: variant.id || `${activityId}-saved-${index + 1}`,
        name: variant.name || `Вариант ${index + 1}`,
        text: variant.text || '',
        builtIn: Boolean(variant.builtIn)
      }));
    }

    // Keep older user-edited texts, while adding the new built-in library once.
    const used = new Set();
    const merged = builtIn.map((variant) => {
      const savedIndex = saved.findIndex((candidate, index) => !used.has(index) && (
        (candidate.id && candidate.id === variant.id) ||
        (candidate.name && candidate.name === variant.name) ||
        (candidate.text && candidate.text === variant.text)
      ));
      if (savedIndex < 0) return variant;
      used.add(savedIndex);
      return { ...variant, ...saved[savedIndex], id: variant.id, builtIn: true };
    });
    saved.forEach((variant, index) => {
      if (used.has(index)) return;
      merged.push({
        id: variant.id || `${activityId}-legacy-${index + 1}`,
        name: variant.name || `Мой вариант ${index + 1}`,
        text: variant.text || '',
        builtIn: false
      });
    });
    return merged;
  }

  function renderExtra(activity, record) {
    if (!activity.poem || !activity.poem.length) return '';
    const variants = getVariants(activity.id);
    const selectedIndex = Math.max(0, Math.min(Number(record.variantSelections[activity.id] || 0), variants.length - 1));
    const selected = variants[selectedIndex] || variants[0];
    const text = escapeHtml(selected.text).replace(/\r?\n/g, '<br>');
    const tools = `<div class="text-tools"><button class="next-variant" type="button" data-activity-id="${activity.id}" aria-label="Показать следующий вариант">${escapeHtml(activity.extraType === 'story' ? '↻ Другая история' : '↻ Ещё вариант')}</button><span class="variant-count" aria-live="polite">${selectedIndex + 1} из ${variants.length}</span><button class="edit-text" type="button" data-activity-id="${activity.id}">Изменить</button></div>`;
    if (activity.extraType === 'story') return `${tools}<div class="story"><p class="story-text">${text}</p></div>`;
    return `${tools}<div class="poem"><span class="quote" aria-hidden="true">“</span><p class="poem-text">${text}</p></div>`;
  }

  function renderActivity(activity, record) {
    const title = escapeHtml(activity.title);
    return `
      <article class="activity" data-activity-id="${activity.id}">
        <div class="activity-top">
          <div class="activity-icon" aria-hidden="true">${activity.icon}</div>
          <div class="activity-title-wrap">
            <h3>${title}</h3>
            <span class="duration">${escapeHtml(activity.duration)}</span>
          </div>
          <button class="check" type="button" role="checkbox" aria-checked="false" aria-label="Отметить: ${title}">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>
          </button>
        </div>
        <p class="activity-text">${escapeHtml(activity.text)}</p>
        ${renderExtra(activity, record)}
      </article>`;
  }

  function render() {
    const tabFragment = document.createDocumentFragment();
    const panelFragment = document.createDocumentFragment();
    const record = ensureDay(selectedDate);

    DAY.forEach((block, index) => {
      const theme = THEMES[block.theme];
      const isFirst = index === 0;
      const tab = document.createElement('button');
      tab.type = 'button';
      tab.className = 'tab';
      tab.id = `tab-${block.id}`;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-controls', `panel-${block.id}`);
      tab.setAttribute('aria-selected', isFirst ? 'true' : 'false');
      tab.tabIndex = isFirst ? 0 : -1;
      tab.style.setProperty('--tab-color', theme.color);
      tab.style.setProperty('--tab-soft', theme.soft);
      tab.style.setProperty('--tab-ink', theme.ink);
      tab.style.setProperty('--tab-line', theme.line);
      tab.innerHTML = `<span class="num">${index + 1}</span><span class="tab-label">${escapeHtml(block.short)}</span>`;
      tab.addEventListener('click', () => activate(index));
      tab.addEventListener('keydown', (event) => onTabKeydown(event, index));
      tabFragment.appendChild(tab);

      const panel = document.createElement('section');
      panel.className = 'panel';
      panel.id = `panel-${block.id}`;
      panel.setAttribute('role', 'tabpanel');
      panel.setAttribute('aria-labelledby', `tab-${block.id}`);
      panel.hidden = !isFirst;
      panel.style.setProperty('--theme-color', theme.color);
      panel.style.setProperty('--theme-soft', theme.soft);
      panel.style.setProperty('--theme-ink', theme.ink);
      panel.style.setProperty('--theme-line', theme.line);
      panel.innerHTML = `
        <div class="panel-head">
          <div class="panel-emoji" aria-hidden="true">${block.emoji}</div>
          <div class="panel-copy">
            <p class="panel-kicker">Бодрствование ${index + 1}</p>
            <h2>${escapeHtml(block.title)}</h2>
            <p class="panel-sub">${escapeHtml(block.subtitle)}</p>
          </div>
          <div class="progress-box">
            <span class="progress-label" aria-live="polite">0 из ${block.activities.length}</span>
            <div class="progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="${block.activities.length}" aria-valuenow="0" aria-label="Выполнено занятий">
              <span class="progress-fill"></span>
            </div>
          </div>
        </div>
        <div class="panel-note">${escapeHtml(block.note)}</div>
        <div class="cards">${block.activities.map((activity) => renderActivity(activity, record)).join('')}</div>`;
      panelFragment.appendChild(panel);
    });

    tabsEl.replaceChildren(tabFragment);
    panelsEl.replaceChildren(panelFragment);
    tabs.splice(0, tabs.length, ...tabsEl.querySelectorAll('.tab'));
    panels.splice(0, panels.length, ...panelsEl.querySelectorAll('.panel'));
  }

  function activate(index, options) {
    const opts = options || {};
    const tab = tabs[index];
    if (!tab || !panels[index]) return;
    tabs.forEach((item, i) => {
      const selected = i === index;
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
      item.tabIndex = selected ? 0 : -1;
      panels[i].hidden = !selected;
    });
    if (opts.focus) tab.focus();
    if (opts.updateHash !== false) {
      const hash = `#${DAY[index].id}`;
      if (window.location.hash !== hash) {
        try { window.history.replaceState(null, '', hash); } catch (error) { /* Optional tab URL. */ }
      }
    }
    if (!prefersReducedMotion) {
      const left = tab.offsetLeft - (tabsEl.clientWidth - tab.offsetWidth) / 2;
      tabsEl.scrollTo({ left: Math.max(0, left), behavior: 'smooth' });
    }
  }

  function onTabKeydown(event, index) {
    let next = null;
    if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
    if (event.key === 'ArrowLeft') next = (index - 1 + tabs.length) % tabs.length;
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tabs.length - 1;
    if (next === null) return;
    event.preventDefault();
    activate(next, { focus: true });
  }

  function initialTab() {
    const id = window.location.hash.replace('#', '');
    const index = DAY.findIndex((block) => block.id === id);
    return index >= 0 ? index : 0;
  }

  function setTodayAndAge() {
    const todayText = dateLabel(todayKey());
    todayEl.textContent = todayText.charAt(0).toUpperCase() + todayText.slice(1);
    const now = dateFromKey(todayKey());
    let months = (now.getFullYear() - BIRTH_DATE.getFullYear()) * 12 + now.getMonth() - BIRTH_DATE.getMonth();
    let monthDate = new Date(BIRTH_DATE.getFullYear(), BIRTH_DATE.getMonth() + months, BIRTH_DATE.getDate());
    if (now < monthDate) {
      months -= 1;
      monthDate = new Date(BIRTH_DATE.getFullYear(), BIRTH_DATE.getMonth() + months, BIRTH_DATE.getDate());
    }
    if (months < 12) {
      const completedMonths = Math.max(0, months);
      const days = Math.max(0, Math.round((now - monthDate) / 86400000));
      const monthText = `${completedMonths} ${pluralWord(completedMonths, 'месяц', 'месяца', 'месяцев')}`;
      ageEl.textContent = days
        ? `${monthText} и ${days} ${pluralWord(days, 'день', 'дня', 'дней')}`
        : monthText;
      return;
    }

    const years = Math.floor(months / 12);
    const remainingMonths = months % 12;
    const yearText = `${years} ${pluralWord(years, 'год', 'года', 'лет')}`;
    const monthText = remainingMonths
      ? ` и ${remainingMonths} ${pluralWord(remainingMonths, 'месяц', 'месяца', 'месяцев')}`
      : '';
    ageEl.textContent = `${yearText}${monthText}`;
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toastEl.classList.remove('is-visible'), 3200);
  }

  function updateProgress(panel) {
    const checks = panel.querySelectorAll('.check');
    const total = checks.length;
    let done = 0;
    checks.forEach((check) => { if (check.getAttribute('aria-checked') === 'true') done += 1; });
    const label = panel.querySelector('.progress-label');
    const track = panel.querySelector('.progress-track');
    const fill = panel.querySelector('.progress-fill');
    if (label) label.textContent = done === total && total > 0 ? `${done} из ${total} · готово` : `${done} из ${total}`;
    if (track) track.setAttribute('aria-valuenow', String(done));
    if (fill) fill.style.width = total ? `${(done / total) * 100}%` : '0%';
  }

  function isComplete(panel) {
    const checks = panel.querySelectorAll('.check');
    return checks.length > 0 && Array.from(checks).every((check) => check.getAttribute('aria-checked') === 'true');
  }

  function updateCheckLabel(button, card, checked) {
    const title = card.querySelector('h3') ? card.querySelector('h3').textContent : '';
    button.setAttribute('aria-label', `${checked ? 'Снять отметку' : 'Отметить'}: ${title}`);
  }

  function applyState() {
    panelsEl.querySelectorAll('.activity').forEach((card) => {
      const checked = Boolean(state.checked[card.dataset.activityId]);
      const button = card.querySelector('.check');
      if (!button) return;
      button.setAttribute('aria-checked', checked ? 'true' : 'false');
      updateCheckLabel(button, card, checked);
      card.classList.toggle('is-done', checked);
    });
    panels.forEach(updateProgress);
  }

  function markDayChanged() {
    state.updatedAt = new Date().toISOString();
    store.days[selectedDate] = state;
    saveLocal();
    renderHistory();
    scheduleCloudDay(selectedDate);
  }

  function toggleCheck(button) {
    const card = button.closest('.activity');
    if (!card) return;
    const panel = button.closest('.panel');
    const id = card.dataset.activityId;
    const next = button.getAttribute('aria-checked') !== 'true';
    button.setAttribute('aria-checked', next ? 'true' : 'false');
    updateCheckLabel(button, card, next);
    card.classList.toggle('is-done', next);
    if (next) state.checked[id] = true;
    else {
      delete state.checked[id];
      celebrated.delete(panel.id);
    }
    markDayChanged();
    updateProgress(panel);
    if (next && isComplete(panel) && !celebrated.has(panel.id)) {
      celebrated.add(panel.id);
      showToast('Вот и всё на сегодня — можно просто побыть рядом 🤍');
    }
  }

  function refreshDay() {
    state = ensureDay(selectedDate);
    dateInput.value = selectedDate;
    dateInput.min = store.startDate;
    dateInput.max = todayKey();
    render();
    applyState();
    renderSleeps();
    renderDashboardControls();
    updateDashboard();
    renderHistory();
    document.getElementById('previous-day').disabled = selectedDate <= store.startDate;
    document.getElementById('next-day').disabled = selectedDate >= todayKey();
    document.getElementById('go-today').hidden = selectedDate === todayKey();
    activate(initialTab(), { updateHash: false });
  }

  function chooseDay(key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || key < store.startDate || key > todayKey()) return;
    selectedDate = key;
    celebrated.clear();
    refreshDay();
  }

  function historyKeys() {
    const keys = [];
    let key = store.startDate;
    const today = todayKey();
    let guard = 0;
    while (key <= today && guard < 4000) {
      keys.push(key);
      key = addDays(key, 1);
      guard += 1;
    }
    if (!keys.includes(today)) keys.push(today);
    return keys.reverse();
  }

  function renderHistory() {
    const keys = historyKeys();
    historySummary.textContent = `История дней · ${keys.length}`;
    historyList.innerHTML = keys.map((key) => {
      const record = store.days[key] ? normalizeDayRecord(store.days[key]) : defaultDayRecord();
      const checkedCount = Object.values(record.checked).filter(Boolean).length;
      const sleepCount = record.sleeps.length;
      const description = `${checkedCount} занятий · ${sleepCount} ${pluralWord(sleepCount, 'сон', 'сна', 'снов')}`;
      const current = key === selectedDate;
      return `<button class="history-day ${current ? 'is-current' : ''}" type="button" data-date="${key}" aria-current="${current ? 'date' : 'false'}"><span>${escapeHtml(dateLabel(key, { day: 'numeric', month: 'long', year: 'numeric' }))}</span><small>${escapeHtml(description)}</small></button>`;
    }).join('');
  }

  function parseTime(value) {
    if (!/^\d{2}:\d{2}$/.test(value || '')) return null;
    const [hours, minutes] = value.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function durationMinutes(sleep) {
    const start = parseTime(sleep.start);
    if (start === null) return 0;
    let end = parseTime(sleep.end);
    if (end === null) {
      if (selectedDate !== todayKey()) return 0;
      const now = new Date();
      end = now.getHours() * 60 + now.getMinutes();
      if (end < start) return 0;
    } else if (end < start) {
      end += 24 * 60;
    }
    return Math.max(0, end - start);
  }

  function formatDuration(totalMinutes) {
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    return `${hours} ч ${String(minutes).padStart(2, '0')} мин`;
  }

  function timePickerMarkup(field, value, label) {
    const minutes = parseTime(value);
    const selectedHour = minutes === null ? '' : String(Math.floor(minutes / 60)).padStart(2, '0');
    const selectedMinute = minutes === null ? '' : String(minutes % 60).padStart(2, '0');
    const hours = Array.from({ length: 24 }, (_, hour) => {
      const option = String(hour).padStart(2, '0');
      return `<option value="${option}" ${option === selectedHour ? 'selected' : ''}>${option}</option>`;
    }).join('');
    const minuteOptions = Array.from({ length: 60 }, (_, minute) => {
      const option = String(minute).padStart(2, '0');
      return `<option value="${option}" ${option === selectedMinute ? 'selected' : ''}>${option}</option>`;
    }).join('');
    const nowButton = field === 'start'
      ? '<button class="time-now" type="button">Сейчас</button>'
      : '';
    return `<div class="time-group" data-time-field="${escapeHtml(field)}">
      <span class="time-label">${escapeHtml(label)}</span>
      <div class="time-selects">
        <select class="time-part time-hour" aria-label="${escapeHtml(label)} — часы">
          <option value="" ${selectedHour === '' ? 'selected' : ''}>ч</option>${hours}
        </select>
        <span class="time-colon" aria-hidden="true">:</span>
        <select class="time-part time-minute" aria-label="${escapeHtml(label)} — минуты">
          <option value="" ${selectedMinute === '' ? 'selected' : ''}>мин</option>${minuteOptions}
        </select>
        ${nowButton}
        <button class="time-clear" type="button" aria-label="Очистить время: ${escapeHtml(label)}" title="Очистить">×</button>
      </div>
    </div>`;
  }

  function readTimeGroup(group) {
    const hour = group.querySelector('.time-hour').value;
    const minute = group.querySelector('.time-minute').value;
    return hour && minute ? `${hour}:${minute}` : '';
  }

  function updateTimeGroup(group) {
    const value = readTimeGroup(group);
    const sleepEntry = group.closest('.sleep-entry');
    if (sleepEntry) {
      const sleep = state.sleeps.find((item) => item.id === sleepEntry.dataset.sleepId);
      if (sleep) sleep[group.dataset.timeField] = value;
    } else {
      state[group.dataset.timeField] = value;
    }
    markDayChanged();
    updateSleepStats();
    updateDashboard();
  }

  function clearTimeGroup(group) {
    group.querySelectorAll('.time-part').forEach((select) => { select.value = ''; });
    updateTimeGroup(group);
  }

  function renderSleeps() {
    const sleeps = state.sleeps;
    document.getElementById('add-sleep').textContent = `＋ Сон ${sleeps.length + 1}`;
    if (!sleeps.length) {
      sleepList.innerHTML = '<p class="sleep-empty">Добавьте сон, когда малышка уснёт. Время можно поправить в любой момент.</p>';
    } else {
      sleepList.innerHTML = sleeps.map((sleep, index) => {
        const running = Boolean(sleep.start && !sleep.end);
        const elapsed = durationMinutes(sleep);
        return `<article class="sleep-entry" data-sleep-id="${escapeHtml(sleep.id)}">
          <div class="sleep-entry-title"><span class="sleep-number">${index + 1}</span><strong>Сон ${index + 1}</strong><span class="sleep-duration">${running ? `Идёт · ${formatDuration(elapsed)}` : formatDuration(elapsed)}</span></div>
          <div class="sleep-times">
            ${timePickerMarkup('start', sleep.start, `Сон ${index + 1}, начало`)}
            <span class="sleep-dash" aria-hidden="true">—</span>
            ${timePickerMarkup('end', sleep.end, `Сон ${index + 1}, конец`)}
          </div>
          <div class="sleep-actions">${running ? '<button class="finish-sleep" type="button">Закончить сон сейчас</button>' : ''}<button class="delete-sleep" type="button" aria-label="Удалить сон ${index + 1}">Удалить</button></div>
        </article>`;
      }).join('');
    }
    updateSleepStats();
  }

  function updateSleepStats() {
    const total = state.sleeps.reduce((sum, sleep) => sum + durationMinutes(sleep), 0);
    sleepTotalEl.textContent = formatDuration(total);
    sleepList.querySelectorAll('.sleep-entry').forEach((entry) => {
      const sleep = state.sleeps.find((item) => item.id === entry.dataset.sleepId);
      if (!sleep) return;
      const running = Boolean(sleep.start && !sleep.end);
      const duration = entry.querySelector('.sleep-duration');
      if (duration) duration.textContent = running ? `Идёт · ${formatDuration(durationMinutes(sleep))}` : formatDuration(durationMinutes(sleep));
      const actions = entry.querySelector('.sleep-actions');
      const finish = actions && actions.querySelector('.finish-sleep');
      if (running && actions && !finish) {
        const button = document.createElement('button');
        button.className = 'finish-sleep';
        button.type = 'button';
        button.textContent = 'Закончить сон сейчас';
        actions.prepend(button);
      } else if (!running && finish) {
        finish.remove();
      }
    });
  }

  function renderDashboardControls() {
    document.getElementById('dashboard-date').textContent = dateLabel(selectedDate, {
      day: 'numeric', month: 'long'
    });
    document.getElementById('day-start-control').innerHTML = timePickerMarkup('dayStart', state.dayStart, 'Проснулась');
    document.getElementById('day-end-control').innerHTML = timePickerMarkup('dayEnd', state.dayEnd, 'Начался ночной сон');
  }

  function dayBounds() {
    const start = parseTime(state.dayStart);
    const end = parseTime(state.dayEnd);
    if (start === null || end === null) return null;
    let span = end - start;
    if (span <= 0) span += 24 * 60;
    return { start, span };
  }

  function timelineSegments(bounds) {
    const naps = state.sleeps
      .filter((sleep) => parseTime(sleep.start) !== null)
      .map((sleep) => {
        const startClock = parseTime(sleep.start);
        const start = (startClock - bounds.start + 1440) % 1440;
        const end = start + durationMinutes(sleep);
        return { start, end };
      })
      .filter((sleep) => sleep.end > 0 && sleep.start < bounds.span)
      .sort((a, b) => a.start - b.start);

    const segments = [];
    let cursor = 0;
    naps.forEach((nap) => {
      const start = Math.max(cursor, nap.start, 0);
      const end = Math.min(nap.end, bounds.span);
      if (start > cursor) segments.push({ kind: 'awake', start: cursor, end: start });
      if (end > start) segments.push({ kind: 'sleep', start, end });
      cursor = Math.max(cursor, end);
    });
    if (cursor < bounds.span) segments.push({ kind: 'awake', start: cursor, end: bounds.span });
    return segments;
  }

  function updateDashboard() {
    const totalSleep = state.sleeps.reduce((sum, sleep) => sum + durationMinutes(sleep), 0);
    document.getElementById('dashboard-sleep').textContent = formatDuration(totalSleep);
    document.getElementById('dashboard-nap-count').textContent = String(state.sleeps.length);
    const bounds = dayBounds();
    const timeline = document.getElementById('day-timeline');
    if (!bounds) {
      document.getElementById('dashboard-awake').textContent = '—';
      timeline.innerHTML = '<p class="timeline-prompt">Добавьте время пробуждения и начала ночного сна — и здесь появится весь ритм дня.</p>';
      return;
    }

    const segments = timelineSegments(bounds);
    const sleepInsideDay = segments
      .filter((segment) => segment.kind === 'sleep')
      .reduce((sum, segment) => sum + segment.end - segment.start, 0);
    document.getElementById('dashboard-awake').textContent = formatDuration(Math.max(0, bounds.span - sleepInsideDay));
    const endClock = (bounds.start + bounds.span) % 1440;
    const middleClock = (bounds.start + Math.round(bounds.span / 2)) % 1440;
    const clockText = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    const blocks = segments.map((segment) => {
      const duration = segment.end - segment.start;
      const width = (duration / bounds.span) * 100;
      const label = width >= 18 ? (segment.kind === 'sleep' ? 'Сон' : 'Бодрствует') : '';
      return `<div class="timeline-segment is-${segment.kind}" style="width:${width}%" title="${segment.kind === 'sleep' ? 'Сон' : 'Бодрствование'} · ${formatDuration(duration)}">${label}</div>`;
    }).join('');
    timeline.innerHTML = `
      <div class="timeline-axis"><span>${escapeHtml(state.dayStart)}</span><span>${clockText(middleClock)}</span><span>${clockText(endClock)}</span></div>
      <div class="timeline-track" role="img" aria-label="Временная шкала сна и бодрствования">${blocks || '<div class="timeline-segment is-awake" style="width:100%">Бодрствует</div>'}</div>
      <div class="timeline-legend"><span><i class="legend-swatch is-sleep"></i>Сон</span><span><i class="legend-swatch is-awake"></i>Бодрствование</span></div>`;
  }

  function currentTime() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  function addSleep() {
    state.sleeps.push({
      id: `sleep-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      start: '',
      end: ''
    });
    markDayChanged();
    renderSleeps();
    updateDashboard();
    const last = sleepList.querySelector('.sleep-entry:last-child .time-hour');
    if (last && !last.value) last.focus();
  }

  function openEditor(activityId) {
    const activity = activityById(activityId);
    if (!activity) return;
    editorActivityId = activityId;
    editorVariants = getVariants(activityId).map((variant) => ({ ...variant }));
    editorVariantIndex = Math.min(Number(state.variantSelections[activityId] || 0), editorVariants.length - 1);
    document.getElementById('text-editor-title').textContent = activity.extraType === 'story' ? 'Текст сказки' : 'Текст песенки или стишка';
    renderEditorOptions();
    fillEditorFields();
    const dialog = document.getElementById('text-editor');
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }

  function renderEditorOptions() {
    const select = document.getElementById('variant-choice');
    select.innerHTML = editorVariants.map((variant, index) => `<option value="${index}">${escapeHtml(variant.name || `Вариант ${index + 1}`)}</option>`).join('');
    select.value = String(editorVariantIndex);
    document.getElementById('delete-variant').disabled = editorVariants.length <= 1 || Boolean(editorVariants[editorVariantIndex] && editorVariants[editorVariantIndex].builtIn);
  }

  function fillEditorFields() {
    const variant = editorVariants[editorVariantIndex];
    if (!variant) return;
    document.getElementById('variant-name').value = variant.name;
    document.getElementById('variant-text').value = variant.text;
  }

  function commitEditorFields() {
    const name = document.getElementById('variant-name').value.trim();
    const text = document.getElementById('variant-text').value.trim();
    if (!name || !text) return false;
    editorVariants[editorVariantIndex] = { ...editorVariants[editorVariantIndex], name, text };
    return true;
  }

  function closeEditor() {
    const dialog = document.getElementById('text-editor');
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }

  function saveEditor(event) {
    event.preventDefault();
    if (!commitEditorFields()) {
      showToast('Добавьте название и текст варианта.');
      return;
    }
    store.variants[editorActivityId] = editorVariants;
    store.fullVariantLists[editorActivityId] = true;
    state.variantSelections[editorActivityId] = editorVariantIndex;
    markDayChanged();
    saveSettings();
    closeEditor();
    refreshDay();
    showToast('Текст сохранён 🌿');
  }

  function cycleVariant(button) {
    const id = button.dataset.activityId;
    const variants = getVariants(id);
    if (variants.length < 2) return;
    const current = Math.max(0, Math.min(Number(state.variantSelections[id] || 0), variants.length - 1));
    const index = (current + 1) % variants.length;
    state.variantSelections[id] = index;
    const article = button.closest('.activity');
    const variant = variants[index];
    if (!variant || !article) return;
    const target = article.querySelector('.poem-text, .story-text');
    if (target) target.innerHTML = escapeHtml(variant.text).replace(/\r?\n/g, '<br>');
    const counter = article.querySelector('.variant-count');
    if (counter) counter.textContent = `${index + 1} из ${variants.length}`;
    markDayChanged();
  }

  function resetChecks() {
    if (!window.confirm('Снять отметки о занятиях за этот день? Сны останутся в дневнике.')) return;
    state.checked = {};
    celebrated.clear();
    markDayChanged();
    applyState();
    showToast('Отметки сняты. Записи о сне сохранены.');
  }

  function setSyncText(text) {
    syncStatus.textContent = text;
  }

  function cloudConfigured() {
    const config = window.LITTLE_DAY_SUPABASE || {};
    return Boolean(config.url && config.anonKey && !String(config.url).includes('YOUR_') && !String(config.anonKey).includes('YOUR_'));
  }

  function setCloudUser(user) {
    currentUser = user || null;
    loginForm.hidden = Boolean(currentUser);
    signOutButton.hidden = !currentUser;
    if (currentUser) {
      setSyncText(`Вошли как ${currentUser.email || 'родитель'}`);
      syncFromCloud();
    } else {
      cloudReady = false;
      setSyncText('Войдите, чтобы синхронизировать дневник');
    }
  }

  async function initCloud() {
    if (!cloudConfigured()) {
      loginForm.hidden = true;
      signOutButton.hidden = true;
      setSyncText('Пока хранится на этом устройстве');
      return;
    }
    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
      setSyncText('Не загрузился модуль синхронизации');
      return;
    }
    const config = window.LITTLE_DAY_SUPABASE;
    supabaseClient = window.supabase.createClient(config.url, config.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    supabaseClient.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION' || event === 'SIGNED_OUT') {
        setCloudUser(session && session.user);
      }
    });
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) {
      setSyncText('Не удалось проверить вход');
      return;
    }
    setCloudUser(data.session && data.session.user);
  }

  async function syncFromCloud() {
    if (!supabaseClient || !currentUser || syncingUserId === currentUser.id) return;
    const userId = currentUser.id;
    syncingUserId = userId;
    cloudReady = false;
    setSyncText('Загружаем дневник…');
    const [daysResult, settingsResult] = await Promise.all([
      supabaseClient.from('daily_records').select('day,payload,updated_at'),
      supabaseClient.from('family_settings').select('payload,updated_at').eq('id', 'shared').maybeSingle()
    ]);
    if (daysResult.error || settingsResult.error) {
      syncingUserId = null;
      setSyncText('Не получилось открыть общий дневник. Проверьте доступ и настройки.');
      return;
    }
    if (!currentUser || currentUser.id !== userId) {
      syncingUserId = null;
      return;
    }

    const remoteDays = new Map((daysResult.data || []).map((row) => [row.day, row]));
    const allDays = new Set([...Object.keys(store.days), ...remoteDays.keys()]);
    for (const key of allDays) {
      const local = store.days[key] ? normalizeDayRecord(store.days[key]) : null;
      const row = remoteDays.get(key);
      const remote = row ? normalizeDayRecord(row.payload) : null;
      if (local && remote) {
        if (Date.parse(local.updatedAt || 0) > Date.parse(remote.updatedAt || row.updated_at || 0)) {
          await writeCloudDay(key, local, true);
        } else {
          store.days[key] = remote;
        }
      } else if (remote) {
        store.days[key] = remote;
      } else if (local) {
        await writeCloudDay(key, local, true);
      }
    }

    const remoteSettings = settingsResult.data && settingsResult.data.payload;
    const remoteSettingsDate = settingsResult.data && settingsResult.data.updated_at;
    const localSettingsDate = store.settingsUpdatedAt || new Date(0).toISOString();
    if (remoteSettings && Date.parse(localSettingsDate) <= Date.parse(remoteSettings.updatedAt || remoteSettingsDate || 0)) {
      store.variants = remoteSettings.variants || {};
      store.fullVariantLists = remoteSettings.fullVariantLists && typeof remoteSettings.fullVariantLists === 'object'
        ? remoteSettings.fullVariantLists
        : {};
      store.settingsUpdatedAt = remoteSettings.updatedAt || remoteSettingsDate;
    } else if (Object.keys(store.variants).length) {
      await writeCloudSettings(true);
    }

    const datedRecords = Object.keys(store.days).sort();
    if (datedRecords.length && datedRecords[0] < store.startDate) store.startDate = datedRecords[0];
    saveLocal();
    cloudReady = true;
    syncingUserId = null;
    if (selectedDate > todayKey()) selectedDate = todayKey();
    state = ensureDay(selectedDate);
    refreshDay();
    setSyncText(`Синхронизировано · ${currentUser.email || 'семейный дневник'}`);
  }

  async function writeCloudDay(key, record, quiet) {
    if (!supabaseClient || !currentUser) return false;
    const payload = normalizeDayRecord(record);
    payload.updatedAt = payload.updatedAt || new Date().toISOString();
    const { error } = await supabaseClient.from('daily_records').upsert({ day: key, payload }, { onConflict: 'day' });
    if (error) {
      if (!quiet) setSyncText('Не удалось сохранить в облако. Проверьте разрешённый адрес почты.');
      return false;
    }
    return true;
  }

  function scheduleCloudDay(key) {
    if (!supabaseClient || !currentUser || !cloudReady) return;
    setSyncText('Сохраняем изменения…');
    window.clearTimeout(pendingDayTimers.get(key));
    const timer = window.setTimeout(async () => {
      const ok = await writeCloudDay(key, store.days[key]);
      if (ok) {
        setSyncText(`Синхронизировано · ${currentUser.email || 'семейный дневник'}`);
        renderHistory();
      }
    }, 350);
    pendingDayTimers.set(key, timer);
  }

  function saveSettings() {
    store.settingsUpdatedAt = new Date().toISOString();
    saveLocal();
    if (!supabaseClient || !currentUser || !cloudReady) return;
    setSyncText('Сохраняем ваши варианты…');
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(() => writeCloudSettings(false), 350);
  }

  async function writeCloudSettings(quiet) {
    if (!supabaseClient || !currentUser) return false;
    const payload = {
      variants: store.variants,
      fullVariantLists: store.fullVariantLists || {},
      updatedAt: store.settingsUpdatedAt || new Date().toISOString()
    };
    const { error } = await supabaseClient.from('family_settings').upsert({ id: 'shared', payload }, { onConflict: 'id' });
    if (error) {
      if (!quiet) setSyncText('Не получилось синхронизировать тексты');
      return false;
    }
    if (!quiet) setSyncText(`Синхронизировано · ${currentUser.email || 'семейный дневник'}`);
    return true;
  }

  loginForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = document.getElementById('login-email').value.trim();
    if (!supabaseClient || !email) return;
    const submit = loginForm.querySelector('button[type="submit"]');
    submit.disabled = true;
    setSyncText('Отправляем письмо со ссылкой…');
    const { error } = await supabaseClient.auth.signInWithOtp({
      email,
      options: { emailRedirectTo: `${window.location.origin}${window.location.pathname}` }
    });
    submit.disabled = false;
    setSyncText(error
      ? 'Не удалось отправить письмо. Проверьте адрес и настройки.'
      : 'Письмо отправлено. Откройте ссылку из почты на этом устройстве.');
  });

  signOutButton.addEventListener('click', async () => {
    if (!supabaseClient) return;
    await supabaseClient.auth.signOut();
    showToast('Вы вышли из общего дневника.');
  });

  panelsEl.addEventListener('click', (event) => {
    const check = event.target.closest('.check');
    if (check) return toggleCheck(check);
    const next = event.target.closest('.next-variant');
    if (next) return cycleVariant(next);
    const edit = event.target.closest('.edit-text');
    if (edit) openEditor(edit.dataset.activityId);
  });

  sleepList.addEventListener('change', (event) => {
    if (event.target.matches('.time-part')) updateTimeGroup(event.target.closest('.time-group'));
  });

  const dayStartControl = document.getElementById('day-start-control');
  const dayEndControl = document.getElementById('day-end-control');
  [dayStartControl, dayEndControl].forEach((control) => {
    control.addEventListener('change', (event) => {
      if (event.target.matches('.time-part')) updateTimeGroup(event.target.closest('.time-group'));
    });
  });

  document.addEventListener('click', (event) => {
    const clearButton = event.target.closest('.time-clear');
    if (clearButton) clearTimeGroup(clearButton.closest('.time-group'));
    const nowButton = event.target.closest('.time-now');
    if (nowButton) {
      const group = nowButton.closest('.time-group');
      const now = currentTime().split(':');
      group.querySelector('.time-hour').value = now[0];
      group.querySelector('.time-minute').value = now[1];
      updateTimeGroup(group);
    }
  });

  sleepList.addEventListener('click', (event) => {
    const entry = event.target.closest('.sleep-entry');
    if (!entry) return;
    const id = entry.dataset.sleepId;
    if (event.target.closest('.delete-sleep')) {
      state.sleeps = state.sleeps.filter((sleep) => sleep.id !== id);
      markDayChanged();
      renderSleeps();
      updateDashboard();
    } else if (event.target.closest('.finish-sleep')) {
      const sleep = state.sleeps.find((item) => item.id === id);
      if (sleep) {
        sleep.end = currentTime();
        markDayChanged();
        renderSleeps();
        updateDashboard();
      }
    }
  });

  document.getElementById('add-sleep').addEventListener('click', addSleep);
  dateInput.addEventListener('change', () => chooseDay(dateInput.value));
  document.getElementById('previous-day').addEventListener('click', () => chooseDay(addDays(selectedDate, -1)));
  document.getElementById('next-day').addEventListener('click', () => chooseDay(addDays(selectedDate, 1)));
  document.getElementById('go-today').addEventListener('click', () => chooseDay(todayKey()));
  historyList.addEventListener('click', (event) => {
    const button = event.target.closest('[data-date]');
    if (button) chooseDay(button.dataset.date);
  });
  document.getElementById('reset').addEventListener('click', resetChecks);

  const editorForm = document.getElementById('editor-form');
  document.getElementById('editor-close').addEventListener('click', closeEditor);
  document.getElementById('editor-cancel').addEventListener('click', closeEditor);
  editorForm.addEventListener('submit', saveEditor);
  document.getElementById('variant-choice').addEventListener('change', (event) => {
    if (!commitEditorFields()) {
      showToast('Сначала заполните название и текст варианта.');
      event.target.value = String(editorVariantIndex);
      return;
    }
    editorVariantIndex = Number(event.target.value);
    fillEditorFields();
    document.getElementById('delete-variant').disabled = editorVariants.length <= 1 || Boolean(editorVariants[editorVariantIndex] && editorVariants[editorVariantIndex].builtIn);
  });
  document.getElementById('add-variant').addEventListener('click', () => {
    if (!commitEditorFields()) {
      showToast('Сначала заполните название и текст текущего варианта.');
      return;
    }
    editorVariants.push({
      id: `${editorActivityId}-custom-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name: `Мой вариант ${editorVariants.length + 1}`,
      text: '',
      builtIn: false
    });
    editorVariantIndex = editorVariants.length - 1;
    renderEditorOptions();
    fillEditorFields();
    document.getElementById('variant-name').focus();
  });
  document.getElementById('delete-variant').addEventListener('click', () => {
    if (editorVariants.length <= 1) return;
    if (editorVariants[editorVariantIndex].builtIn) {
      showToast('Встроенный вариант можно изменить; удаляются только ваши варианты.');
      return;
    }
    editorVariants.splice(editorVariantIndex, 1);
    editorVariantIndex = Math.max(0, editorVariantIndex - 1);
    renderEditorOptions();
    fillEditorFields();
  });
  document.getElementById('text-editor').addEventListener('click', (event) => {
    if (event.target === event.currentTarget) closeEditor();
  });

  window.addEventListener('hashchange', () => {
    const index = initialTab();
    const selected = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    if (index !== selected) activate(index, { updateHash: false });
  });

  if (Object.keys(store.days).length) {
    const earliest = Object.keys(store.days).sort()[0];
    if (earliest < store.startDate) store.startDate = earliest;
  }
  store.startDate = store.startDate || todayKey();
  if (store.startDate > todayKey()) store.startDate = todayKey();
  state = ensureDay(selectedDate);
  saveLocal();
  setTodayAndAge();
  refreshDay();
  initCloud();
  window.setInterval(() => {
    setTodayAndAge();
    dateInput.max = todayKey();
    document.getElementById('next-day').disabled = selectedDate >= todayKey();
    renderHistory();
    if (state.sleeps.some((sleep) => sleep.start && !sleep.end) && selectedDate === todayKey()) {
      updateSleepStats();
      updateDashboard();
    }
  }, 60000);
})();
