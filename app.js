(function () {
  'use strict';

  const STORAGE_KEY = 'little-day-progress-v1';
  const tabsEl = document.getElementById('tabs');
  const panelsEl = document.getElementById('panels');
  const toastEl = document.getElementById('toast');
  const todayEl = document.getElementById('today');
  const resetBtn = document.getElementById('reset');
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const tabs = [];
  const panels = [];
  let state = loadState();
  const celebrated = new Set();
  let toastTimer = null;

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderExtra(activity) {
    if (!activity.poem || !activity.poem.length) return '';
    const lines = activity.poem.map(escapeHtml).join('<br>');
    if (activity.extraType === 'story') {
      return `<div class="story"><p>${lines}</p></div>`;
    }
    return `<div class="poem"><span class="quote" aria-hidden="true">“</span><p>${lines}</p></div>`;
  }

  function renderActivity(activity) {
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
        ${renderExtra(activity)}
      </article>`;
  }

  function render() {
    const tabFragment = document.createDocumentFragment();
    const panelFragment = document.createDocumentFragment();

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
        <div class="cards">${block.activities.map(renderActivity).join('')}</div>
      `;
      panelFragment.appendChild(panel);
    });

    tabsEl.appendChild(tabFragment);
    panelsEl.appendChild(panelFragment);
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
        try {
          window.history.replaceState(null, '', hash);
        } catch (error) {
          // Hash updates are a convenience; tabs still work without them.
        }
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

  function todayKey() {
    const date = new Date();
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function loadState() {
    const fresh = { date: todayKey(), checked: {} };
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (!raw) return fresh;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.date !== fresh.date || !parsed.checked) return fresh;
      return { date: parsed.date, checked: parsed.checked };
    } catch (error) {
      return fresh;
    }
  }

  function saveState() {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      // The page still works without storage.
    }
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.add('is-visible');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('is-visible');
    }, 3200);
  }

  function updateProgress(panel) {
    const checks = panel.querySelectorAll('.check');
    const total = checks.length;
    let done = 0;
    checks.forEach((check) => {
      if (check.getAttribute('aria-checked') === 'true') done += 1;
    });

    const label = panel.querySelector('.progress-label');
    const track = panel.querySelector('.progress-track');
    const fill = panel.querySelector('.progress-fill');

    if (label) {
      label.textContent = done === total && total > 0
        ? `${done} из ${total} · готово`
        : `${done} из ${total}`;
    }
    if (track) track.setAttribute('aria-valuenow', String(done));
    if (fill) fill.style.width = total ? `${(done / total) * 100}%` : '0%';
  }

  function isComplete(panel) {
    const checks = panel.querySelectorAll('.check');
    if (!checks.length) return false;
    return Array.from(checks).every((check) => check.getAttribute('aria-checked') === 'true');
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

    if (next) {
      state.checked[id] = true;
    } else {
      delete state.checked[id];
      celebrated.delete(panel.id);
    }

    saveState();
    updateProgress(panel);

    if (next && isComplete(panel) && !celebrated.has(panel.id)) {
      celebrated.add(panel.id);
      showToast('Все занятия отмечены. Можно просто обняться 🤍');
    }
  }

  function applyState() {
    panelsEl.querySelectorAll('.activity').forEach((card) => {
      const id = card.dataset.activityId;
      const checked = Boolean(state.checked[id]);
      const button = card.querySelector('.check');
      if (!button) return;
      button.setAttribute('aria-checked', checked ? 'true' : 'false');
      updateCheckLabel(button, card, checked);
      card.classList.toggle('is-done', checked);
    });
    panels.forEach(updateProgress);
  }

  function updateCheckLabel(button, card, checked) {
    const title = card.querySelector('h3') ? card.querySelector('h3').textContent : '';
    button.setAttribute('aria-label', `${checked ? 'Снять отметку' : 'Отметить'}: ${title}`);
  }

  function setToday() {
    try {
      const formatter = new Intl.DateTimeFormat('ru-RU', {
        weekday: 'long',
        day: 'numeric',
        month: 'long'
      });
      const text = formatter.format(new Date());
      todayEl.textContent = text.charAt(0).toUpperCase() + text.slice(1);
    } catch (error) {
      todayEl.textContent = 'сегодня';
    }
  }

  function initialTab() {
    const id = window.location.hash.replace('#', '');
    const index = DAY.findIndex((block) => block.id === id);
    return index >= 0 ? index : 0;
  }

  render();

  tabsEl.querySelectorAll('.tab').forEach((tab) => tabs.push(tab));
  panelsEl.querySelectorAll('.panel').forEach((panel) => panels.push(panel));

  panelsEl.addEventListener('click', (event) => {
    const button = event.target.closest('.check');
    if (!button) return;
    toggleCheck(button);
  });

  resetBtn.addEventListener('click', () => {
    const confirmed = window.confirm('Сбросить все отметки и начать день заново?');
    if (!confirmed) return;
    state = { date: todayKey(), checked: {} };
    celebrated.clear();
    saveState();
    applyState();
    showToast('Новый день — чистый лист 🌿');
  });

  window.addEventListener('hashchange', () => {
    const index = initialTab();
    const selected = tabs.findIndex((tab) => tab.getAttribute('aria-selected') === 'true');
    if (index !== selected) activate(index, { updateHash: false });
  });

  applyState();
  setToday();
  activate(initialTab(), { updateHash: false });
})();
