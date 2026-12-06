// 설정집 검색 로직. 화면 코드와 분리해 브라우저 테스트에서 단독으로 검증할 수 있게 한다.
(() => {
  const normalize = (s) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const compact = (s) => normalize(s).replace(/ /g, '');

  // '기본세팅'처럼 . ! ? 같은 기호만 키워드로 둔 항목이 있다. 글자·숫자가 없는 키워드는 검색에서 뺀다.
  const isUsableKeyword = (k) => /[\p{L}\p{N}]/u.test(k ?? '');

  // 프로필 소개의 마크다운 표시(인용 >, 굵게 **, 링크 [글](주소))를 걷어 내 읽기 좋은 텍스트로 만든다.
  const cleanInline = (line) => line.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\*\*/g, '');
  const cleanMarkdown = (s) => s
    .split('\n')
    .map((line) => cleanInline(line.replace(/^\s*(?:>\s?)+/, '')))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // 소개 글을 '# 제목' 줄 기준으로 항목으로 나눈다. 첫 제목 앞의 글은 '소개' 항목이 된다.
  function splitAbout(text) {
    const sections = [];
    let cur = { name: '소개', lines: [] };
    for (const line of text.split('\n')) {
      const h = line.match(/^\s*(?:>\s*)*#{1,6}\s+(.+?)\s*#*\s*$/);
      if (h) {
        sections.push(cur);
        cur = { name: cleanInline(h[1]).trim(), lines: [] };
      } else {
        cur.lines.push(line);
      }
    }
    sections.push(cur);
    return sections
      .map((s) => ({ name: s.name, content: cleanMarkdown(s.lines.join('\n')) }))
      .filter((s) => s.content);
  }

  // 설정집이 없는 플롯도 많다. 프로필의 소개 글과 캐릭터 설명을 설정집과 같은 형태의 묶음으로 만든다.
  function profileBooks(plot) {
    const out = [];
    const profileUrl = `https://zeta-ai.io/ko/plots/${plot.id}/profile`;
    const aboutText = (plot.about?.contents ?? [])
      .filter((c) => c.type === 'text' && c.content)
      .map((c) => c.content)
      .join('\n\n');
    const intro = [aboutText, plot.longDescription].filter(Boolean).join('\n\n');
    const sections = intro ? splitAbout(intro) : [];
    if (sections.length) {
      out.push({
        id: `about:${plot.id}`, kind: 'profile', title: '프로필 소개', description: plot.shortDescription ?? '', sourceUrl: profileUrl,
        items: sections.map((s, i) => ({ id: `about:${plot.id}:${i}`, name: s.name, keywords: [], content: s.content })),
      });
    }
    const chars = (plot.about?.characters ?? [])
      .filter((c) => c.name && c.description)
      .map((c, i) => ({ id: `character:${c.characterId ?? i}`, name: c.name, keywords: [c.name], content: cleanMarkdown(c.description) }));
    if (chars.length) {
      out.push({ id: `characters:${plot.id}`, kind: 'profile', title: '캐릭터', description: '프로필의 캐릭터 소개', sourceUrl: profileUrl, items: chars });
    }
    return out;
  }

  // 플롯 응답(/v1/plots/:plotId)에서 검색용 항목 목록을 만든다. 설정집이 먼저, 프로필 소개·캐릭터가 뒤에 온다.
  function buildIndex(plot) {
    const items = [];
    const books = [];
    const lorebooks = (plot?.lorebooks ?? [])
      .filter((b) => !b.blacklisted)
      .map((b) => ({ ...b, kind: 'lorebook', sourceUrl: `https://zeta-ai.io/ko/lorebooks/${b.id}` }));
    [...lorebooks, ...(plot ? profileBooks(plot) : [])].forEach((book, bookOrder) => {
      books.push({ id: book.id, kind: book.kind, title: book.title ?? '', description: book.description ?? '', sourceUrl: book.sourceUrl });
      (book.items ?? []).forEach((it, itemOrder) => {
        if (it.blacklisted) return;
        items.push({
          id: it.id,
          name: it.name ?? '',
          keywords: (it.keywords ?? []).map((k) => String(k).trim()).filter(Boolean),
          content: it.content ?? '',
          lorebookId: book.id,
          lorebookTitle: book.title ?? '',
          order: bookOrder * 10000 + (it.sequence ?? itemOrder),
        });
      });
    });
    items.sort((a, b) => a.order - b.order);
    // 항목이 하나도 없는 설정집은 목록에서 뺀다.
    const shown = books
      .map((b) => ({ ...b, itemIds: items.filter((i) => i.lorebookId === b.id).map((i) => i.id) }))
      .filter((b) => b.itemIds.length);
    return {
      plotId: plot?.id,
      plotName: plot?.name ?? '',
      lorebookCount: shown.filter((b) => b.kind === 'lorebook').length,
      books: shown,
      items,
    };
  }


  const countOccurrences = (hay, needle) => {
    if (!needle) return 0;
    let n = 0;
    for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length)) n++;
    return n;
  };

  // 점수: 키워드 일치 > 이름 일치 > 본문 포함. 선택한 말에 조사가 붙어도('아델리아가') 키워드를 찾도록
  // '선택한 말이 키워드를 포함하는 경우'도 인정한다. 결과가 없으면 빈 배열을 돌려준다.
  // scope: 'title'(항목 이름·키워드), 'content'(본문), 'all'(둘 다)
  function search(index, query, scope = 'all') {
    const q = normalize(query);
    const qc = compact(query);
    if (!qc) return [];
    const useTitle = scope !== 'content';
    const useContent = scope !== 'title';
    const results = [];
    for (const item of index.items) {
      let score = 0;
      let reason = '';
      const terms = [query.trim()];
      for (const kw of useTitle ? item.keywords : []) {
        if (!isUsableKeyword(kw)) continue;
        const kc = compact(kw);
        let s = 0;
        if (kc === qc) s = 100;
        else if (kc.length >= 2 && qc.includes(kc)) s = 60;
        else if (qc.length >= 2 && kc.includes(qc)) s = 50;
        if (s) {
          terms.push(kw);
          if (s > score) { score = s; reason = `키워드 '${kw}'`; }
        }
      }
      const nc = useTitle ? compact(item.name) : '';
      if (nc && (nc.includes(qc) || (nc.length >= 2 && qc.includes(nc)))) {
        const s = nc === qc ? 90 : 40;
        if (s > score) { score = s; reason = '항목 이름'; }
      }
      if (!useContent) {
        if (score) results.push({ item, score, reason, terms });
        continue;
      }
      const hits = countOccurrences(compact(item.content), qc);
      if (hits) {
        // 본문에 검색어 전체가 있으면 그것만 강조한다. '소드' 같은 짧은 키워드까지 칠하면 찾던 말이 묻힌다.
        terms.length = 1;
        if (score) { score += Math.min(hits, 5); reason += ` · 본문 ${hits}회`; }
        else { score = 20 + Math.min(hits, 5) * 2; reason = `본문 ${hits}회`; }
      } else if (!score && q.includes(' ')) {
        // 여러 단어를 선택했을 때 모든 단어가 본문에 있으면 낮은 점수로 보여준다.
        const words = q.split(' ').filter((w) => w.length >= 2);
        const body = normalize(item.content);
        if (words.length >= 2 && words.every((w) => body.includes(w))) {
          score = 10;
          reason = '본문에 모든 단어';
          terms.push(...words);
        }
      }
      if (score) results.push({ item, score, reason, terms });
    }
    results.sort((a, b) => b.score - a.score || a.item.order - b.item.order);
    return results;
  }

  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 본문을 강조 구간으로 나눈다. 띄어쓰기 차이('소드그레듀에이트')도 같은 말로 본다.
  // 결과는 [{text, hit}] 배열이며, 화면에서는 textContent로만 넣는다.
  function segments(text, terms) {
    const pats = [...new Set((terms ?? []).map((t) => compact(t)).filter((t) => t.length >= 1))]
      .sort((a, b) => b.length - a.length)
      .map((t) => [...t].map(escapeRe).join('\\s*'));
    if (!pats.length || !text) return [{ text: text ?? '', hit: false }];
    const re = new RegExp(pats.join('|'), 'giu');
    const out = [];
    let last = 0;
    for (const m of text.matchAll(re)) {
      if (!m[0]) continue;
      if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
      out.push({ text: m[0], hit: true });
      last = m.index + m[0].length;
    }
    if (last < text.length) out.push({ text: text.slice(last), hit: false });
    return out;
  }

  globalThis.ZetaLoreSearch = { normalize, isUsableKeyword, buildIndex, search, segments };
})();
