(() => {
  // 최상위 페이지에서 한 번만 실행한다.
  if (window.top !== window || document.getElementById('zeta-lore-finder')) return;
  const { buildIndex, search, segments } = globalThis.ZetaLoreSearch;

  const API = 'https://api.zeta-ai.io';
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  const MAX_SELECTION = 40;

  // ── 데이터 ─────────────────────────────────────────────

  // 제타 웹은 로그인 토큰을 TOKEN 쿠키에 보관한다. 채팅방의 플롯 ID를 물을 때만 쓴다.
  function readToken() {
    const m = document.cookie.match(/(?:^|;\s*)TOKEN=([^;]+)/);
    return m ? decodeURIComponent(m[1]).replace(/^"|"$/g, '') : null;
  }

  class ApiError extends Error {
    constructor(status, code) { super(`HTTP_${status}`); this.status = status; this.code = code; }
  }

  // auth: 'required'는 토큰이 있어야 하고, 'optional'은 토큰이 있으면 보낸다.
  // 노출 등급 라벨이 붙은 플롯은 비로그인 요청에 404(plot detail hidden by exposure label)를 돌려주므로
  // 플롯 정보도 로그인 토큰을 함께 보낸다. 토큰이 만료되어 401이면 토큰 없이 한 번 더 시도한다.
  async function getJson(path, { auth = 'none' } = {}) {
    const token = auth === 'none' ? null : readToken();
    if (auth === 'required' && !token) throw new ApiError(401, 'NO_TOKEN');
    const res = await fetch(API + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (res.ok) return res.json();
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && token && auth === 'optional') return getJson(path);
    throw new ApiError(res.status, /exposure label/.test(body.message ?? '') ? 'HIDDEN' : body.code);
  }

  // 현재 주소에서 연결 대상을 찾는다. 플롯 페이지는 주소에 플롯 ID가 있고, 채팅방은 방 ID만 있다.
  function contextFromUrl(url = location.href) {
    const plot = url.match(new RegExp(`/plots/(${UUID})`, 'i'));
    if (plot) return { key: `plot:${plot[1]}`, plotId: plot[1] };
    const room = url.match(new RegExp(`/rooms/(${UUID})`, 'i'));
    if (room) return { key: `room:${room[1]}`, roomId: room[1] };
    return null;
  }

  // 연결 대상의 설정을 불러온다.
  // - 플롯 페이지: 플롯 정보 API(/v1/plots/:id). 설정집·프로필 소개·캐릭터 설명이 모두 있다.
  // - 채팅방: 채팅방 정보(/v1/rooms/:id)로 플롯 ID를 얻고 플롯 정보 API를 먼저 시도한다.
  //   제타가 플롯을 숨기면(노출 등급 라벨) 플롯 정보 API는 로그인해도 404지만, 이미 있는 채팅방의 정보에는
  //   플롯 데이터(설정집 포함, 프로필 소개 제외)가 들어 있으므로 그것으로 대신한다.
  // 화면의 /plots/ 링크로 추측하지 않는다. 추천 플롯 링크를 잘못 연결할 수 있어서, 실패하면 직접 연결을 안내한다.
  async function loadForContext(ctx) {
    if (ctx.plotId) return loadIndex(ctx.plotId);
    let roomPlot = null;
    try {
      const room = await getJson(`/v1/rooms/${ctx.roomId}`, { auth: 'required' });
      roomPlot = room?.plot ?? room?.room?.plot ?? null;
    } catch { /* plot-id로 한 번 더 시도한다. */ }
    let plotId = roomPlot?.id;
    if (!plotId) {
      try { plotId = (await getJson(`/v1/rooms/${ctx.roomId}/plot-id`, { auth: 'required' }))?.plotId; } catch { /* 아래에서 안내한다. */ }
    }
    if (!plotId) throw new Error('PLOT_NOT_FOUND');
    try {
      return await loadIndex(plotId);
    } catch (e) {
      if (!roomPlot) throw e;
      return { ...buildIndex(roomPlot), fromRoom: true };
    }
  }

  const indexCache = new Map();
  function loadIndex(plotId) {
    if (!indexCache.has(plotId)) {
      const p = getJson(`/v1/plots/${plotId}`, { auth: 'optional' }).then(buildIndex);
      p.catch(() => indexCache.delete(plotId));
      indexCache.set(plotId, p);
    }
    return indexCache.get(plotId);
  }

  // 고정 항목·검색 범위는 확장 프로그램 로컬 저장소에 보관한다. 테스트처럼 확장 API가 없으면 메모리에만 둔다.
  const memoryStore = new Map();
  const store = {
    async get(key) {
      if (globalThis.chrome?.storage?.local) return (await chrome.storage.local.get(key))[key];
      return memoryStore.get(key);
    },
    async set(key, value) {
      if (globalThis.chrome?.storage?.local) return chrome.storage.local.set({ [key]: value });
      memoryStore.set(key, value);
    },
  };

  // ── 화면 뼈대 ──────────────────────────────────────────

  const host = document.createElement('div');
  host.id = 'zeta-lore-finder';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>
      /* 글꼴은 Pretendard(제타 페이지가 이미 불러온 "Pretendard Variable"), 색은 open-color 색표 값만 쓴다. */
      :host { all: initial; }
      * { box-sizing: border-box; }
      .root { font-family: "Pretendard Variable", Pretendard, sans-serif; color: #e9ecef; font-size: 13px; letter-spacing: -0.01em; }
      button { font: inherit; color: inherit; cursor: pointer; letter-spacing: inherit; }
      aside { position: fixed; right: 12px; top: 16px; bottom: 16px; z-index: 2147483000;
        width: min(400px, calc((100vw - 600px) / 2 - 24px)); min-width: 300px;
        display: flex; flex-direction: column; overflow: hidden;
        background: #212529; border: 1px solid #343a40; border-radius: 16px; }
      header { padding: 14px 14px 12px; border-bottom: 1px solid #343a40; }
      .row { display: flex; align-items: center; gap: 6px; }
      .title { font-weight: 700; font-size: 15px; color: #f8f9fa; flex: 1; }
      .ghost { background: none; border: 1px solid #495057; border-radius: 8px; padding: 4px 9px; font-size: 12px; color: #dee2e6; white-space: nowrap; }
      .ghost:hover { background: #343a40; }
      .status { margin-top: 8px; font-size: 12px; color: #adb5bd; line-height: 1.5; }
      .status .plot { display: block; font-size: 13px; font-weight: 600; color: #f1f3f5; }
      .status.error { color: #ffa8a8; }
      input { width: 100%; margin-top: 10px; padding: 9px 12px; border-radius: 10px; font: inherit;
        border: 1px solid #343a40; background: #343a40; color: #f1f3f5; outline: none; }
      input::placeholder { color: #868e96; }
      input:focus { border-color: #9775fa; }
      .scopes { display: flex; gap: 2px; margin-top: 8px; padding: 3px; border-radius: 10px; background: #343a40; }
      .scopes button { flex: 1; border: 0; background: none; border-radius: 8px; padding: 5px 0; font-size: 12px; color: #adb5bd; }
      .scopes button:hover { color: #f1f3f5; }
      .scopes button.on { background: #7048e8; color: #f8f9fa; font-weight: 600; }
      main { position: relative; flex: 1; min-height: 0; overflow-y: auto; padding: 10px 14px 18px;
        scrollbar-width: thin; scrollbar-color: #495057 #212529; }
      .section { font-size: 11px; font-weight: 600; color: #868e96; margin: 12px 0 8px; }
      .empty { color: #adb5bd; line-height: 1.7; padding: 14px 2px; white-space: pre-line; }
      .card { display: block; width: 100%; text-align: left; background: #343a40; border: 1px solid #343a40;
        border-radius: 12px; padding: 11px 12px; margin-bottom: 8px; }
      .card:hover { border-color: #845ef7; }
      .name { font-weight: 600; font-size: 14px; color: #f8f9fa; }
      .meta { font-size: 12px; color: #adb5bd; margin-top: 3px; line-height: 1.5; }
      .chips { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 7px; }
      .chip { font-size: 11px; padding: 2px 8px; border-radius: 999px; background: #495057; color: #dee2e6; border: 0; }
      .booktop { position: sticky; top: -10px; z-index: 1; margin: -10px -14px 0; padding: 10px 14px;
        background: #212529; border-bottom: 1px solid #343a40; }
      .booktitle { font-weight: 700; font-size: 14px; color: #f8f9fa; flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      a.source { color: #b197fc; font-size: 12px; white-space: nowrap; text-decoration: none; }
      a.source:hover { text-decoration: underline; }
      .toc { margin-top: 8px; max-height: 80px; overflow-y: auto; scrollbar-width: thin; scrollbar-color: #495057 #212529; }
      .toc .chip { background: #343a40; color: #ced4da; }
      .section-row { display: flex; align-items: center; justify-content: space-between; }
      .link { border: 0; background: none; padding: 0; font-size: 11px; color: #868e96; }
      .link:hover { color: #dee2e6; text-decoration: underline; }
      .recent { margin-top: 0; margin-bottom: 4px; }
      .recent .chip { background: #343a40; color: #dee2e6; font-size: 12px; padding: 3px 10px; }
      .recent .chip:hover, .toc .chip:hover { background: #6741d9; color: #f8f9fa; }
      .entry { padding: 14px 0 16px; border-bottom: 1px solid #343a40; }
      .entry.focus { animation: flash 1.6s ease-out; }
      @keyframes flash { from { background: #343a40; } to { background: #212529; } }
      .entry .row .name { flex: 1; font-size: 15px; font-weight: 700; }
      .body { margin-top: 10px; font-size: 13.5px; line-height: 1.75; color: #e9ecef; white-space: pre-wrap; word-break: keep-all; overflow-wrap: anywhere; }
      mark { background: #ffe066; color: #212529; border-radius: 3px; padding: 0 2px; }
      .connect { margin-top: 10px; }
      .connect .row input { margin-top: 0; }
      #open, #find { position: fixed; z-index: 2147483001; border: 0; border-radius: 999px;
        background: #7950f2; color: #f8f9fa; padding: 7px 13px; font-size: 12.5px; font-weight: 600; }
      #open:hover, #find:hover { background: #7048e8; }
      #open { right: 16px; top: 16px; }
      [hidden] { display: none !important; }
      @media (max-width: 1100px) { aside { width: min(400px, calc(100vw - 24px)); } }
    </style>
    <div class="root">
      <button id="open" hidden>설정 찾기</button>
      <button id="find" hidden title="Ctrl+Shift+F">설정 찾기</button>
      <aside aria-label="설정 찾기 패널">
        <header>
          <div class="row"><span class="title">설정 찾기</span><button class="ghost" id="close">접기</button></div>
          <div class="status" id="status">연결할 플롯을 찾는 중…</div>
          <form class="connect" id="connect" hidden>
            <div class="row"><input id="plot-input" placeholder="플롯 주소 또는 ID"><button class="ghost" type="submit">연결</button></div>
          </form>
          <input id="query" type="search" placeholder="단어를 선택하거나 직접 입력 (Ctrl+Shift+F)" autocomplete="off">
          <div class="scopes" role="group" aria-label="검색 범위">
            <button class="ghost" type="button" data-scope="title" title="항목 이름과 키워드에서 찾기">제목</button>
            <button class="ghost" type="button" data-scope="all" title="이름·키워드와 본문에서 찾기">제목+내용</button>
            <button class="ghost" type="button" data-scope="content" title="본문에서만 찾기">내용</button>
          </div>
        </header>
        <main id="main"></main>
      </aside>
    </div>`;

  const $ = (id) => shadow.getElementById(id);
  const panel = shadow.querySelector('aside');
  const main = $('main');
  const queryInput = $('query');
  const statusEl = $('status');
  const scopeButtons = [...shadow.querySelectorAll('[data-scope]')];
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  };
  const button = (cls, text, onclick) => {
    const b = el('button', cls, text);
    b.type = 'button';
    b.onclick = onclick;
    return b;
  };

  // view: 'list'(검색어가 없으면 홈, 있으면 검색 결과) 또는 'book'(설정집 읽기)
  const state = {
    ctx: null, index: null, query: '', scope: 'all', pins: [], recent: [],
    view: 'list', book: null, // book: { id, focusId, terms }
    listScroll: { home: 0, results: 0 },
  };

  function setStatus(text, isError = false) {
    statusEl.textContent = text;
    statusEl.classList.toggle('error', isError);
  }

  function setConnected(plotName, detail) {
    statusEl.classList.remove('error');
    statusEl.replaceChildren(el('span', 'plot', plotName), document.createTextNode(detail));
  }

  function openPanel() { panel.hidden = false; $('open').hidden = true; }
  function closePanel() { panel.hidden = true; $('open').hidden = false; }

  const usableKeywords = (keywords) => keywords.filter((k) => /[\p{L}\p{N}]/u.test(k));
  function renderChips(keywords) {
    const box = el('div', 'chips');
    usableKeywords(keywords).slice(0, 8).forEach((k) => box.append(el('span', 'chip', k)));
    return box;
  }

  const listKind = () => (state.query.trim() ? 'results' : 'home');

  function render() {
    if (!state.index) { main.replaceChildren(); return; }
    if (state.view === 'book') renderBook();
    else renderList();
  }

  // ── 홈·검색 결과 ───────────────────────────────────────

  function itemCard(item, reason, terms) {
    const b = button('card', null, () => {
      if (listKind() === 'results') remember(state.query);
      openBook(item.lorebookId, item.id, terms);
    });
    b.append(el('div', 'name', item.name), el('div', 'meta', [item.lorebookTitle, reason].filter(Boolean).join(' · ')));
    b.append(renderChips(item.keywords));
    return b;
  }

  function renderList() {
    const kind = listKind();
    main.replaceChildren();
    const ix = state.index;
    if (kind === 'home') {
      if (state.recent.length) {
        const head = el('div', 'section section-row');
        head.append(el('span', null, '최근 검색'), button('link', '지우기', clearRecent));
        const box = el('div', 'chips recent');
        state.recent.forEach((q) => box.append(button('chip', q, () => { setQuery(q); remember(q); })));
        main.append(head, box);
      }
      const pinned = state.pins.map((id) => ix.items.find((i) => i.id === id)).filter(Boolean);
      if (pinned.length) {
        main.append(el('div', 'section', '고정한 항목'));
        pinned.forEach((it) => main.append(itemCard(it, '', [])));
      }
      if (!ix.books.length) {
        main.append(el('div', 'empty', '이 플롯에는 공개된 설정집이나 프로필 소개가 없어요.'));
      } else {
        main.append(el('div', 'section', '눌러서 읽기'));
        for (const book of ix.books) {
          const b = button('card', null, () => openBook(book.id, null, []));
          const kind = book.kind === 'lorebook' ? '설정집' : '프로필';
          b.append(el('div', 'name', book.title), el('div', 'meta', [kind, book.description, `${book.itemIds.length}항목`].filter(Boolean).join(' · ')));
          main.append(b);
        }
        if (!pinned.length) {
          main.append(el('div', 'empty', '대화에서 궁금한 단어를 드래그한 뒤 ‘설정 찾기’를 누르면\n관련 항목을 찾아 해당 위치를 열어요.'));
        }
      }
    } else {
      const q = state.query.trim();
      const results = search(ix, q, state.scope);
      const scopeName = { title: '제목', all: '제목+내용', content: '내용' }[state.scope];
      if (!results.length) {
        main.append(el('div', 'empty', `${scopeName}에서 ‘${q}’와(과) 관련된 설정을 찾지 못했어요.`));
      } else {
        main.append(el('div', 'section', `‘${q}’ 검색 결과 ${results.length}개 · ${scopeName}`));
        results.forEach((r) => main.append(itemCard(r.item, r.reason, r.terms)));
      }
    }
    main.scrollTop = state.listScroll[kind] ?? 0;
  }

  // ── 설정집 읽기 ────────────────────────────────────────

  function openBook(bookId, focusId, terms) {
    if (state.view === 'list') state.listScroll[listKind()] = main.scrollTop;
    state.view = 'book';
    state.book = { id: bookId, focusId, terms: terms ?? [] };
    renderBook();
  }

  function backToList() {
    state.view = 'list';
    state.book = null;
    renderList();
  }

  function scrollToEntry(id, flash) {
    const entry = main.querySelector(`[data-item="${CSS.escape(id)}"]`);
    if (!entry) return;
    // 위에 고정된 설정집 제목·목차에 가리지 않게 그 높이만큼 덜 내린다. scrollIntoView는 제타 페이지까지 움직일 수 있어 쓰지 않는다.
    const topBar = main.querySelector('.booktop');
    main.scrollTop = entry.offsetTop - (topBar?.offsetHeight ?? 0) - 4;
    if (flash) {
      entry.classList.remove('focus');
      void entry.offsetWidth; // 같은 항목을 다시 눌러도 깜빡임이 보이게 한다.
      entry.classList.add('focus');
    }
  }

  function renderBook() {
    const ix = state.index;
    const { id, focusId, terms } = state.book;
    const book = ix.books.find((b) => b.id === id);
    main.replaceChildren();
    if (!book) { backToList(); return; }
    const items = book.itemIds.map((iid) => ix.items.find((i) => i.id === iid));

    const top = el('div', 'booktop');
    const bar = el('div', 'row');
    const back = button('ghost', listKind() === 'results' ? '← 검색 결과' : '← 목록', backToList);
    const source = el('a', 'source', '원본 ↗');
    source.href = book.sourceUrl;
    source.target = '_blank';
    source.rel = 'noopener';
    source.title = book.kind === 'lorebook' ? '제타의 원본 설정집 페이지를 새 탭에서 열기' : '제타의 플롯 프로필 페이지를 새 탭에서 열기';
    bar.append(back, el('span', 'booktitle', book.title), source);
    const toc = el('div', 'chips toc');
    items.forEach((it) => toc.append(button('chip', it.name, () => scrollToEntry(it.id, true))));
    top.append(bar, el('div', 'meta', `${items.length}항목 · 아래 목차를 눌러 이동`), toc);
    main.append(top);

    for (const it of items) {
      const entry = el('section', 'entry');
      entry.dataset.item = it.id;
      const head = el('div', 'row');
      const pinBtn = button('ghost', state.pins.includes(it.id) ? '고정 해제' : '고정', () => togglePin(it.id, pinBtn));
      head.append(el('span', 'name', it.name), pinBtn);
      const body = el('div', 'body');
      for (const seg of segments(it.content, terms)) {
        body.append(seg.hit ? el('mark', null, seg.text) : document.createTextNode(seg.text));
      }
      entry.append(head, renderChips(it.keywords), body);
      main.append(entry);
    }

    main.scrollTop = 0;
    if (focusId) requestAnimationFrame(() => scrollToEntry(focusId, true));
  }

  async function togglePin(id, btn) {
    state.pins = state.pins.includes(id) ? state.pins.filter((p) => p !== id) : [...state.pins, id];
    if (btn) btn.textContent = state.pins.includes(id) ? '고정 해제' : '고정';
    await store.set(`pins:${state.index.plotId}`, state.pins);
  }

  // ── 검색 입력 ──────────────────────────────────────────

  function setQuery(q) {
    state.query = q;
    state.listScroll.results = 0;
    state.view = 'list';
    state.book = null;
    if (queryInput.value !== q) queryInput.value = q;
    render();
  }

  // 최근 검색어: 플롯별 최대 RECENT_MAX개. 글자를 칠 때마다가 아니라, 단어를 선택해 찾았을 때·Enter·결과를 눌렀을 때만 남긴다.
  const RECENT_MAX = 8;
  function remember(q) {
    const text = String(q ?? '').replace(/\s+/g, ' ').trim();
    if (!text || !state.index) return;
    state.recent = [text, ...state.recent.filter((r) => r !== text)].slice(0, RECENT_MAX);
    store.set(`recent:${state.index.plotId}`, state.recent);
  }

  function clearRecent() {
    state.recent = [];
    if (state.index) store.set(`recent:${state.index.plotId}`, []);
    render();
  }

  function setScope(scope) {
    state.scope = scope;
    scopeButtons.forEach((b) => b.classList.toggle('on', b.dataset.scope === scope));
    store.set('scope', scope);
    if (state.query.trim()) setQuery(state.query); // 설정집을 읽던 중이면 바뀐 범위의 결과로 돌아간다.
  }

  queryInput.addEventListener('input', () => setQuery(queryInput.value));
  queryInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) remember(queryInput.value); });
  scopeButtons.forEach((b) => { b.onclick = () => setScope(b.dataset.scope); });

  // ── 연결 ───────────────────────────────────────────────

  async function connect(ctx) {
    Object.assign(state, { ctx, index: null, view: 'list', book: null, pins: [], recent: [], listScroll: { home: 0, results: 0 } });
    main.replaceChildren();
    $('connect').hidden = true;
    if (!ctx) {
      setStatus('플롯 페이지나 채팅방에서 사용할 수 있어요. 아래에 플롯 주소를 넣어 직접 연결할 수도 있어요.');
      $('connect').hidden = false;
      return;
    }
    setStatus('설정집을 불러오는 중…');
    try {
      const index = await loadForContext(ctx);
      if (state.ctx !== ctx) return; // 그사이 다른 방으로 이동했다.
      state.index = index;
      state.pins = (await store.get(`pins:${index.plotId}`)) ?? [];
      state.recent = (await store.get(`recent:${index.plotId}`)) ?? [];
      const source = index.fromRoom
        ? `설정집 ${index.lorebookCount}권 · 숨겨진 플롯이라 채팅방 정보에서 불러옴`
        : index.lorebookCount ? `설정집 ${index.lorebookCount}권 + 프로필` : '설정집 없음 · 프로필 소개·캐릭터';
      setConnected(index.plotName, index.items.length ? `${source} · ${index.items.length}항목` : '공개된 설정이 없어요.');
      render();
    } catch (e) {
      if (state.ctx !== ctx) return;
      let msg;
      if (e.message === 'PLOT_NOT_FOUND') msg = '이 채팅방의 플롯을 찾지 못했어요. 로그인 상태를 확인하거나 플롯 주소를 붙여 넣어 연결해 주세요.';
      else if (e.code === 'HIDDEN') msg = readToken()
        ? '제타에서 숨긴(노출 등급 제한) 플롯이라 프로필에서는 설정을 불러올 수 없어요. 이 플롯의 채팅방에서 열면 채팅방 정보로 불러와요.'
        : '제타에서 숨긴(노출 등급 제한) 플롯이에요. 로그인한 뒤 이 플롯의 채팅방에서 열어 주세요.';
      else msg = `설정을 불러오지 못했어요 (${e.message}). 플롯 주소를 붙여 넣어 다시 시도해 주세요.`;
      setStatus(msg, true);
      $('connect').hidden = false;
    }
  }

  $('connect').onsubmit = (ev) => {
    ev.preventDefault();
    const v = $('plot-input').value.trim();
    const m = v.match(new RegExp(UUID, 'i'));
    if (!m) { setStatus('플롯 주소나 ID를 확인해 주세요.', true); return; }
    connect({ key: `manual:${m[0]}`, plotId: m[0] });
  };

  // 제타는 페이지를 새로 불러오지 않고 주소만 바꾸므로, 주소 변화를 주기적으로 확인한다.
  let lastKey;
  function watchUrl() {
    const ctx = contextFromUrl();
    const key = ctx?.key ?? 'none';
    if (key === lastKey) return;
    if (state.ctx?.key?.startsWith('manual:') && !ctx) return; // 직접 연결한 상태는 유지한다.
    lastKey = key;
    connect(ctx);
  }

  // ── 선택한 단어로 찾기 ──────────────────────────────────

  const findBtn = $('find');
  let pendingText = '';

  function hideFind() { findBtn.hidden = true; pendingText = ''; }

  // 페이지에서 선택한 글자(검색에 쓸 만한 길이일 때만)
  function selectedText() {
    const sel = window.getSelection();
    const text = sel?.toString().replace(/\s+/g, ' ').trim() ?? '';
    return text && text.length <= MAX_SELECTION && sel.rangeCount ? text : '';
  }

  document.addEventListener('mouseup', (ev) => {
    if (ev.composedPath().includes(host)) return;
    setTimeout(() => {
      const sel = window.getSelection();
      const text = selectedText();
      if (!text) { hideFind(); return; }
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (!rect.width && !rect.height) { hideFind(); return; }
      pendingText = text;
      findBtn.hidden = false;
      const top = Math.min(rect.bottom + 6, window.innerHeight - 40);
      const left = Math.min(Math.max(rect.left, 8), window.innerWidth - 100);
      findBtn.style.top = `${top}px`;
      findBtn.style.left = `${left}px`;
    }, 0);
  });
  document.addEventListener('mousedown', (ev) => { if (!ev.composedPath().includes(host)) hideFind(); });
  document.addEventListener('scroll', (ev) => { if (!ev.composedPath().includes(host)) hideFind(); }, true);
  document.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') hideFind(); });

  findBtn.onmousedown = (ev) => ev.preventDefault(); // 버튼을 눌러도 선택이 풀리지 않게 한다.
  findBtn.onclick = () => {
    const text = pendingText;
    hideFind();
    openPanel();
    setQuery(text);
    remember(text);
  };

  // 단축키 Ctrl+Shift+F: 패널을 열고 검색창으로 간다. 대화에서 단어를 선택해 둔 채 누르면 그 단어로 바로 찾는다.
  // 한글 입력 상태에서도 동작하도록 글자(ev.key) 대신 키 위치(ev.code)로 판단한다.
  document.addEventListener('keydown', (ev) => {
    if (!(ev.ctrlKey && ev.shiftKey && !ev.altKey && !ev.metaKey && ev.code === 'KeyF')) return;
    ev.preventDefault();
    const text = ev.composedPath().includes(host) ? '' : selectedText();
    hideFind();
    openPanel();
    if (text) { setQuery(text); remember(text); }
    queryInput.focus();
    queryInput.select();
  }, true);

  $('close').onclick = closePanel;
  $('open').onclick = openPanel;
  if (window.innerWidth < 1100) closePanel();

  // ── 시작 ───────────────────────────────────────────────

  document.documentElement.append(host);
  store.get('scope').then((s) => {
    setScope(['title', 'all', 'content'].includes(s) ? s : 'all');
    watchUrl();
    setInterval(watchUrl, 1000);
  });
})();
