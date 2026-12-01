const $ = id => document.getElementById(id);
const params = new URLSearchParams(location.search);

const state = {
  catalog: null,
  collectionId: '',
  selectedSlug: '',
  voter: params.get('voter') || localStorage.getItem('review-voter') || '',
  picks: new Set(),
  filters: { search: '', difficulty: '', type: '', topic: '', length: '' },
  adminCode: sessionStorage.getItem('review-admin-code') || '',
  loadToken: 0
};

let toastTimer;
let voterTimer;

function el(tag, className = '', text = '') {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== '') node.textContent = text;
  return node;
}

async function api(path, { method = 'GET', body, headers = {} } = {}) {
  const response = await fetch(path, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...headers
    },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (!response.ok) {
    const error = new Error(data.error || `Request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return data;
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toast.hidden = true; }, 3200);
}

function collection() {
  return state.catalog?.collections.find(item => item.id === state.collectionId) || null;
}

function problemBySlug(slug) {
  return collection()?.problems.find(problem => problem.slug === slug) || null;
}

function difficultyClass(difficulty) {
  if (difficulty === 'EASY') return 'easy';
  if (difficulty === 'HARD') return 'hard';
  return '';
}

function badge(text, extra = '') {
  return el('span', `badge ${extra}`.trim(), text);
}

function appendProse(container, text) {
  const blocks = String(text || '').split(/\n\s*\n+/).map(block => block.trim()).filter(Boolean);
  if (!blocks.length) {
    container.append(el('p', 'prose muted', 'Not provided.'));
    return;
  }
  for (const block of blocks) container.append(el('p', 'prose', block));
}

function detailSection(title, text) {
  const section = el('section', 'detail-section');
  section.append(el('h3', '', title));
  const body = el('div');
  appendProse(body, text);
  section.append(body);
  return section;
}

function fillGroupedSelect(select, items, { selected = '', label = item => item.title } = {}) {
  select.replaceChildren();
  const groups = new Map();
  for (const item of items) {
    const group = item.sourceTitle || 'Other';
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group).push(item);
  }
  for (const [group, entries] of groups) {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group;
    for (const item of entries) {
      const option = el('option', '', label(item));
      option.value = item.id;
      optgroup.append(option);
    }
    select.append(optgroup);
  }
  select.value = selected;
}

function renderCollections() {
  const select = $('collection-select');
  const items = state.catalog.collections.map(item => ({
    ...item,
    id: item.id,
    title: `${item.title} · ${item.subtitle}`
  }));
  fillGroupedSelect(select, items, { selected: state.collectionId });
  const current = collection();
  $('collection-summary').textContent = current
    ? `${current.sourceTitle}${current.year ? ` ${current.year}` : ''} · ${current.problems.length} statements · ${current.subtitle}`
    : `${state.catalog.collections.length} collections available`;
}

function renderFilterOptions() {
  const select = $('difficulty');
  const current = state.filters.difficulty;
  select.replaceChildren(el('option', '', 'All'));
  select.firstChild.value = '';
  const order = { EASY: 0, MEDIUM: 1, HARD: 2 };
  const difficulties = [...new Set((collection()?.problems || []).map(problem => problem.difficulty))]
    .sort((a, b) => (order[a] ?? 9) - (order[b] ?? 9) || a.localeCompare(b));
  for (const difficulty of difficulties) {
    const option = el('option', '', difficulty.charAt(0) + difficulty.slice(1).toLowerCase());
    option.value = difficulty;
    select.append(option);
  }
  select.value = difficulties.includes(current) ? current : '';
  state.filters.difficulty = select.value;

  const topicSelect = $('topic');
  const currentTopic = state.filters.topic;
  topicSelect.replaceChildren(el('option', '', 'All'));
  topicSelect.firstChild.value = '';
  const topics = [...new Set((collection()?.problems || []).flatMap(problem => problem.topics || []))].sort();
  for (const topic of topics) {
    const option = el('option', '', topic);
    option.value = topic;
    topicSelect.append(option);
  }
  topicSelect.value = topics.includes(currentTopic) ? currentTopic : '';
  state.filters.topic = topicSelect.value;
}

function filteredProblems() {
  const current = collection();
  if (!current) return [];
  const query = state.filters.search.trim().toLocaleLowerCase();
  return current.problems.filter(problem => {
    if (state.filters.difficulty && problem.difficulty !== state.filters.difficulty) return false;
    if (state.filters.type === 'bonus' && !problem.bonus) return false;
    if (state.filters.type === 'regular' && problem.bonus) return false;
    if (state.filters.topic && !(problem.topics || []).includes(state.filters.topic)) return false;
    if (state.filters.length && problem.readingLength !== state.filters.length) return false;
    if (!query) return true;
    const haystack = [
      problem.title,
      problem.statement,
      problem.inputFormat,
      problem.outputFormat,
      problem.constraints,
      problem.difficulty,
      (problem.tags || []).join(' '),
      (problem.topics || []).join(' '),
      problem.sourceTitle,
      problem.year
    ].join(' ').toLocaleLowerCase();
    return haystack.includes(query);
  });
}

function renderList() {
  const list = $('problem-list');
  list.replaceChildren();
  const visible = filteredProblems();
  $('result-count').textContent = `${visible.length} of ${collection()?.problems.length || 0} shown`;

  if (!visible.length) {
    const empty = el('li', 'empty', 'No problems match these filters.');
    list.append(empty);
    updatePickCount();
    return;
  }

  for (const problem of visible) {
    const item = el('li', `problem-item${problem.slug === state.selectedSlug ? ' selected' : ''}`);
    const main = el('div', 'problem-main');

    const open = el('button', 'problem-open');
    open.type = 'button';
    open.setAttribute('aria-label', `Read ${problem.title}`);
    open.append(el('span', 'problem-title', problem.title));
    const sub = el('span', 'problem-sub');
    sub.append(badge(problem.difficulty.toLowerCase(), difficultyClass(problem.difficulty)));
    if (problem.bonus) sub.append(badge('bonus', 'bonus'));
    for (const topic of (problem.topics || []).slice(0, 2)) sub.append(badge(topic));
    open.append(sub);
    open.addEventListener('click', () => {
      state.selectedSlug = problem.slug;
      renderList();
      renderDetail();
    });

    const label = el('label', 'pick-toggle');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.picks.has(problem.slug);
    checkbox.setAttribute('aria-label', `Pick ${problem.title}`);
    checkbox.addEventListener('change', event => {
      if (!togglePick(problem.slug, event.target.checked)) event.target.checked = !event.target.checked;
    });
    label.append(checkbox, el('span', '', 'Pick'));

    main.append(open, label);
    item.append(main);
    list.append(item);
  }
  updatePickCount();
}

function renderDetail() {
  const detail = $('detail');
  detail.replaceChildren();
  const problem = problemBySlug(state.selectedSlug);
  if (!problem) {
    detail.append(el('p', 'muted', 'Choose a problem to read its statement.'));
    return;
  }

  const head = el('div', 'detail-head');
  const heading = el('div');
  heading.append(el('h2', '', problem.title));
  const meta = el('div', 'detail-meta');
  meta.append(badge(problem.difficulty.toLowerCase(), difficultyClass(problem.difficulty)));
  if (problem.bonus) meta.append(badge('bonus problem', 'bonus'));
  if (problem.readingLength) meta.append(badge(`${problem.readingLength} read`));
  for (const topic of problem.topics || []) meta.append(badge(`${topic}?`));
  if (problem.timeLimitMs) meta.append(badge(`${problem.timeLimitMs} ms`));
  if (problem.memoryLimitMb) meta.append(badge(`${problem.memoryLimitMb} MB`));
  heading.append(meta);
  head.append(heading);

  if (problem.sourceUrl) {
    const link = el('a', 'source-link', 'Original archive ↗');
    link.href = problem.sourceUrl;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    head.append(link);
  }
  detail.append(head);

  detail.append(detailSection('Statement', problem.statement));
  if (problem.inputFormat) detail.append(detailSection('Input', problem.inputFormat));
  if (problem.outputFormat) detail.append(detailSection('Output', problem.outputFormat));
  if (problem.constraints && problem.constraints !== problem.inputFormat) {
    detail.append(detailSection('Constraints', problem.constraints));
  }
  if (problem.explanation) detail.append(detailSection('Explanation', problem.explanation));
}

function pickedBonusCount() {
  let count = 0;
  for (const slug of state.picks) if (problemBySlug(slug)?.bonus) count += 1;
  return count;
}

function togglePick(slug, checked) {
  const problem = problemBySlug(slug);
  const current = collection();
  if (!problem || !current) return false;

  if (!checked) {
    state.picks.delete(slug);
  } else {
    const maxPicks = Number(current.maxPicks) || 5;
    if (state.picks.size >= maxPicks) {
      showToast(`You can choose at most ${maxPicks} problems. Remove one first.`);
      return false;
    }
    const maxBonus = Number(current.maxBonusPicks) || 0;
    if (problem.bonus && pickedBonusCount() >= maxBonus) {
      showToast(`You can choose at most ${maxBonus} bonus problem${maxBonus === 1 ? '' : 's'}.`);
      return false;
    }
    state.picks.add(slug);
  }
  updatePickCount();
  $('save-status').textContent = 'Unsaved changes';
  return true;
}

function updatePickCount() {
  const current = collection();
  const max = Number(current?.maxPicks) || 5;
  const bonus = pickedBonusCount();
  const bonusText = bonus ? ` · ${bonus} bonus` : '';
  $('pick-count').textContent = `${state.picks.size}/${max} picked${bonusText}`;
  $('save').disabled = !state.voter.trim();
}

async function loadPicks() {
  const token = ++state.loadToken;
  state.picks.clear();
  const name = state.voter.trim();
  if (name && state.collectionId) {
    try {
      const data = await api(`/api/my-votes?collectionId=${encodeURIComponent(state.collectionId)}&voter=${encodeURIComponent(name)}`);
      if (token !== state.loadToken) return;
      for (const slug of data.picks || []) if (problemBySlug(slug)) state.picks.add(slug);
    } catch (error) {
      if (token === state.loadToken) showToast(`Could not load saved picks: ${error.message}`);
    }
  }
  renderList();
  renderDetail();
}

function selectCollection(id) {
  if (!state.catalog?.collections.some(item => item.id === id)) return;
  state.collectionId = id;
  const current = collection();
  state.selectedSlug = current?.problems[0]?.slug || '';
  state.filters = { search: '', difficulty: '', type: '', topic: '', length: '' };
  $('search').value = '';
  $('difficulty').value = '';
  $('type').value = '';
  $('topic').value = '';
  $('length').value = '';
  renderCollections();
  renderFilterOptions();
  loadPicks();
  const resultsSelect = $('results-collection');
  if (resultsSelect) resultsSelect.value = id;
}

async function savePicks() {
  const name = state.voter.trim();
  if (!name) {
    showToast('Enter your name first.');
    $('voter').focus();
    return;
  }
  $('save-status').textContent = 'Saving…';
  try {
    await api('/api/my-votes', {
      method: 'PUT',
      body: { collectionId: state.collectionId, voter: name, picks: [...state.picks] }
    });
    $('save-status').textContent = `Saved at ${new Date().toLocaleTimeString()}`;
    showToast('Your picks are saved.');
  } catch (error) {
    $('save-status').textContent = '';
    showToast(error.message);
  }
}

function switchTab(which) {
  const results = which === 'results';
  $('review-view').hidden = results;
  $('results-view').hidden = !results;
  $('tab-review').classList.toggle('active', !results);
  $('tab-results').classList.toggle('active', results);
  $('tab-review').setAttribute('aria-selected', String(!results));
  $('tab-results').setAttribute('aria-selected', String(results));
  if (results) loadResults();
}

function renderResultsCollections() {
  const items = state.catalog.collections.map(item => ({
    ...item,
    id: item.id,
    title: `${item.title} · ${item.subtitle}`
  }));
  fillGroupedSelect($('results-collection'), items, { selected: state.collectionId });
}

async function loadResults() {
  const content = $('results-content');
  const gate = $('admin-gate');
  const collectionId = $('results-collection').value || state.collectionId;
  if (!collectionId) return;
  gate.hidden = true;
  content.replaceChildren(el('p', 'muted', 'Loading picks…'));
  try {
    const data = await api(`/api/results?collectionId=${encodeURIComponent(collectionId)}`, {
      headers: state.adminCode ? { 'x-admin-code': state.adminCode } : {}
    });
    $('admin-error').hidden = true;
    renderResults(collectionId, data);
  } catch (error) {
    if (error.status === 401) {
      gate.hidden = false;
      content.replaceChildren();
      $('admin-error').hidden = true;
    } else {
      content.replaceChildren(el('p', 'error-text', error.message));
    }
  }
}

function renderResults(collectionId, data) {
  const content = $('results-content');
  content.replaceChildren();
  const current = state.catalog.collections.find(item => item.id === collectionId);
  const voters = [...(data.voters || [])].sort((a, b) => a.name.localeCompare(b.name));

  if (!voters.length) {
    content.append(el('div', 'card empty', 'Nobody has saved picks for this collection yet.'));
    return;
  }

  const grid = el('div', 'results-grid');
  const topCard = el('section', 'card results-card');
  topCard.append(el('h2', '', 'Most picked'));
  const rankList = el('ul', 'rank-list');
  const ranked = Object.entries(data.totals || {}).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  for (const [slug, count] of ranked) {
    const problem = current?.problems.find(item => item.slug === slug);
    const names = voters.filter(voter => (voter.picks || []).includes(slug)).map(voter => voter.name);
    const row = el('li', 'rank-row');
    row.append(el('span', 'rank-count', String(count)));
    const body = el('div', 'rank-body');
    body.append(el('div', 'rank-title', problem?.title || slug));
    const sub = el('div', 'rank-voters', names.join(', '));
    body.append(sub);
    if (problem?.bonus) body.append(badge('bonus', 'bonus'));
    row.append(body);
    rankList.append(row);
  }
  topCard.append(rankList);

  const voterCard = el('section', 'card results-card');
  voterCard.append(el('h2', '', `By teammate (${voters.length})`));
  for (const voter of voters) {
    const card = el('div', 'card voter-card');
    const name = el('div', 'voter-name');
    name.append(el('strong', '', voter.name));
    const when = voter.updatedAt ? new Date(voter.updatedAt).toLocaleString() : '';
    if (when) name.append(el('span', 'muted small', when));
    card.append(name);
    const chips = el('div', 'pick-chips');
    const picks = voter.picks || [];
    if (!picks.length) {
      chips.append(el('span', 'muted small', 'No picks saved yet.'));
    } else {
      for (const slug of picks) {
        const problem = current?.problems.find(item => item.slug === slug);
        chips.append(el('span', 'chip', problem?.title || slug));
      }
    }
    card.append(chips);
    voterCard.append(card);
  }

  grid.append(topCard, voterCard);
  content.append(grid);
}

function bindEvents() {
  $('voter').value = state.voter;
  $('voter').addEventListener('input', event => {
    state.voter = event.target.value;
    localStorage.setItem('review-voter', state.voter);
    updatePickCount();
    clearTimeout(voterTimer);
    voterTimer = setTimeout(loadPicks, 220);
  });

  $('search').addEventListener('input', event => {
    state.filters.search = event.target.value;
    renderList();
  });
  $('difficulty').addEventListener('change', event => {
    state.filters.difficulty = event.target.value;
    renderList();
  });
  $('type').addEventListener('change', event => {
    state.filters.type = event.target.value;
    renderList();
  });
  $('topic').addEventListener('change', event => {
    state.filters.topic = event.target.value;
    renderList();
  });
  $('length').addEventListener('change', event => {
    state.filters.length = event.target.value;
    renderList();
  });
  $('collection-select').addEventListener('change', event => selectCollection(event.target.value));
  $('clear-filters').addEventListener('click', () => {
    state.filters = { search: '', difficulty: '', type: '', topic: '', length: '' };
    $('search').value = '';
    $('difficulty').value = '';
    $('type').value = '';
    $('topic').value = '';
    $('length').value = '';
    renderList();
  });

  $('save').addEventListener('click', savePicks);
  $('tab-review').addEventListener('click', () => switchTab('review'));
  $('tab-results').addEventListener('click', () => switchTab('results'));
  $('results-collection').addEventListener('change', loadResults);

  $('admin-code').value = state.adminCode;
  $('admin-form').addEventListener('submit', event => {
    event.preventDefault();
    state.adminCode = $('admin-code').value.trim();
    sessionStorage.setItem('review-admin-code', state.adminCode);
    loadResults();
  });
}

async function init() {
  bindEvents();
  try {
    const catalog = await api('/api/catalog');
    state.catalog = catalog;
    const pill = $('storage-pill');
    pill.textContent = catalog.adminProtected ? 'Admin code on' : 'Open team view';
    pill.hidden = false;
    renderResultsCollections();
    selectCollection(params.get('collection') || catalog.collections[0]?.id);
  } catch (error) {
    $('problem-list').replaceChildren(el('li', 'empty', `Could not load statements: ${error.message}`));
  }
}

init();
