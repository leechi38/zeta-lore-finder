"""개발용 브라우저 테스트. 사용자의 Chrome 프로필을 쓰지 않는 별도 헤드리스 Chrome에서 실행한다.

실제 공개 플롯 세 종류에 search.js·content.js를 주입해 확인한다.
  - 칠성: 설정집 3권 + 프로필 소개·캐릭터
  - Escape from Seoul: 설정집 없음, 소개·캐릭터 설명에 설정
  - 혹시 저희 좀 재워 주실 수 있어요?: 설정집 없음, 소개 글이 '# 제목'으로 나뉨
  - 벨카리온: 제타가 숨긴(노출 등급 라벨) 플롯 → 안내 문구, 토큰 전송, 채팅방 정보로 대신 불러오기 확인
채팅방 흐름은 로그인 없이는 열 수 없으므로 채팅방 페이지와 plot-id 응답만 가짜로 두고, 설정은 실제 API에서 받는다.
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / '.test-deps'))
sys.stdout.reconfigure(encoding='utf-8')
from playwright.sync_api import sync_playwright, expect

CHIL = '1cefd98f-e5cc-4100-bdc2-f10484d49989'
EOS = 'b7b75d52-7dc9-445a-9b63-df33d9508c84'
LUV = '4d3256ad-f548-45ed-b548-e2cbfccebdf0'
BELCA = 'b46968ec-e282-49f5-b51e-134e873f458a'
ROOM_ID = '11111111-2222-4333-8444-555555555555'
ROOM_URL = f'https://zeta-ai.io/ko/rooms/{ROOM_ID}'
SCRIPTS = [(ROOT / 'extension' / n).read_text(encoding='utf-8') for n in ('search.js', 'content.js')]
OUT = ROOT / 'test-results'
OUT.mkdir(exist_ok=True)
checks = []


def profile(pid):
    return f'https://zeta-ai.io/ko/plots/{pid}/profile'


def check(name, ok, detail=''):
    checks.append({'check': name, 'ok': bool(ok), 'detail': detail})
    print(('PASS ' if ok else 'FAIL ') + name + (f' — {detail}' if detail else ''))


def inject(page):
    for s in SCRIPTS:
        page.add_script_tag(content=s)


def open_plot(browser, pid):
    ctx = browser.new_context(viewport={'width': 1600, 'height': 1000})
    page = ctx.new_page()
    page.goto(profile(pid), wait_until='domcontentloaded', timeout=60000)
    page.wait_for_timeout(3000)
    inject(page)
    return ctx, page, page.locator('#zeta-lore-finder')


def select_text(page, needle):
    """페이지에서 needle이 들어 있는 글자를 선택하고 mouseup을 보낸다."""
    return page.evaluate("""(needle) => {
      const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode());) {
        const i = n.data.indexOf(needle);
        if (i < 0 || !n.parentElement.offsetParent) continue;
        n.parentElement.scrollIntoView({ block: 'center' });
        return new Promise((ok) => setTimeout(() => {
          const r = document.createRange();
          r.setStart(n, i); r.setEnd(n, i + needle.length);
          const sel = getSelection(); sel.removeAllRanges(); sel.addRange(r);
          const rect = r.getBoundingClientRect();
          n.parentElement.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: rect.left, clientY: rect.top }));
          ok(true);
        }, 300));
      }
      return false;
    }""", needle)


def card_names(panel):
    return [n.strip() for n in panel.locator('main .card .name').all_text_contents()]


def entry_in_view(page, name_part):
    return page.evaluate("""(name) => {
      const root = document.querySelector('#zeta-lore-finder').shadowRoot;
      const main = root.querySelector('main');
      const top = root.querySelector('.booktop').getBoundingClientRect().bottom;
      const e = [...root.querySelectorAll('.entry')].find(x => x.querySelector('.name').textContent.includes(name));
      if (!e) return false;
      const r = e.getBoundingClientRect(), m = main.getBoundingClientRect();
      return r.top >= top - 2 && r.top < m.bottom - 40;
    }""", name_part)


with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome', headless=True)

    # ── 1) 칠성: 설정집 + 프로필 ──
    ctx, page, panel = open_plot(browser, CHIL)
    status = panel.locator('#status')
    expect(status).to_contain_text('항목', timeout=20000)
    check('칠성 연결: 설정집 3권 + 프로필', '설정집 3권 + 프로필' in status.inner_text(), status.inner_text())

    unit = page.evaluate(f"""async () => {{
      const plot = await (await fetch('https://api.zeta-ai.io/v1/plots/{CHIL}')).json();
      const S = window.ZetaLoreSearch;
      const ix = S.buildIndex(plot);
      const top = (q, sc) => (S.search(ix, q, sc)[0] || {{}}).item || {{}};
      const n = (q, sc) => S.search(ix, q, sc).length;
      return {{
        books: ix.books.map(b => [b.kind, b.itemIds.length]),
        kagura: top('무영검').name,
        kaguraCompact: top('무 영 검').name,
        red: [top('빨간색', 'content').name, top('빨간색', 'content').lorebookTitle],
        redTitle: n('빨간색', 'title'),
        none: n('없는단어가나다'),
        punct: n('@'),
        titleSubset: S.search(ix, '루미엘', 'title').every(r => r.item.name.includes('루미엘') || r.item.keywords.some(k => k.includes('루미엘'))),
        contentOnly: S.search(ix, '루미엘', 'content').every(r => r.item.content.replace(/\\s/g, '').includes('루미엘')),
        segs: S.segments('소드 그레듀에이트와 소드그레듀에이트', ['소드 그레듀에이트']).filter(s => s.hit).length,
        noMarkdown: !ix.items.filter(i => i.id.includes(':')).some(i => /\\*\\*|\\]\\(http/.test(i.name + i.content)),
      }};
    }}""")
    check('묶음: 설정집 3권(9·25·12) + 소개 4 + 캐릭터 7',
          unit['books'] == [['lorebook', 9], ['lorebook', 25], ['lorebook', 12], ['profile', 4], ['profile', 7]], str(unit['books']))
    check('검색: 키워드 무영검 → 카구라', '카구라' in (unit['kagura'] or ''), str(unit['kagura']))
    check('검색: 띄어쓰기가 달라도 같은 결과', unit['kaguraCompact'] == unit['kagura'])
    check('범위 내용: 캐릭터 소개 본문에서 찾음', unit['red'] == ['신시아', '캐릭터'], str(unit['red']))
    check('범위 제목: 본문에만 있는 말은 못 찾음', unit['redTitle'] == 0)
    check('범위 제목: 결과가 모두 이름·키워드 일치', unit['titleSubset'])
    check('범위 내용: 결과가 모두 본문 포함', unit['contentOnly'])
    check('검색: 없는 단어는 결과 없음', unit['none'] == 0)
    check('검색: 기호 키워드(@ ! ?)는 매칭 안 함', unit['punct'] == 0, str(unit['punct']))
    check('강조: 띄어쓰기 차이까지 2곳 표시', unit['segs'] == 2)
    check('프로필 글의 마크다운(**, 링크) 제거', unit['noMarkdown'])

    cards = card_names(panel)
    check('홈: 설정집 3권 + 프로필 소개 + 캐릭터', cards[-2:] == ['프로필 소개', '캐릭터'] and len(cards) == 5, ', '.join(cards))

    # 단어 선택 → 버튼 → 결과 → 설정집에서 해당 위치로 열기
    check('페이지에서 단어 선택', select_text(page, '무영검'))
    expect(panel.locator('#find')).to_be_visible(timeout=5000)
    panel.locator('#find').click()
    expect(panel.locator('main .card').first).to_be_visible(timeout=5000)
    names = card_names(panel)
    check('선택어로 검색, 첫 결과 카구라 항목', '카구라' in names[0], ', '.join(names[:3]))
    check('검색창에 선택어 채움', panel.locator('#query').input_value() == '무영검')
    panel.locator('main .card').first.click()
    expect(panel.locator('.booktitle')).to_be_visible(timeout=5000)
    page.wait_for_timeout(300)
    check('결과를 누르면 설정집이 패널에서 열림', panel.locator('.booktitle').inner_text() == 'Equinox 판타지 세계관 최강자')
    check('설정집 전체 항목 표시', panel.locator('.entry').count() == 25, str(panel.locator('.entry').count()))
    check('해당 항목 위치로 이동(목차에 안 가림)', entry_in_view(page, '카구라'))
    focus = panel.locator('.entry', has=page.locator('.name', has_text='카구라'))
    marks = focus.locator('mark').all_text_contents()
    check('원문에서 검색어 강조', marks and all(m == '무영검' for m in marks), ', '.join(marks))
    check('원본 링크: 설정집 페이지', '/lorebooks/' in (panel.locator('a.source').get_attribute('href') or ''))
    page.screenshot(path=str(OUT / 'panel-book.png'))
    focus.get_by_role('button', name='고정', exact=True).click()
    check('설정집 안에서 고정', focus.get_by_role('button', name='고정 해제').count() == 1)

    # 읽는 중 검색, 뒤로, 범위 버튼
    panel.locator('#query').fill('빨간색')
    check('읽는 중 검색하면 결과로 전환', panel.locator('.booktitle').count() == 0 and card_names(panel)[:1] == ['신시아'])
    panel.locator('main .card').first.click()
    check('프로필 결과 → 캐릭터 묶음에서 열림', panel.locator('.booktitle').inner_text() == '캐릭터')
    check('원본 링크: 프로필 페이지', '/profile' in (panel.locator('a.source').get_attribute('href') or ''))
    panel.get_by_role('button', name='← 검색 결과').click()
    check('뒤로 → 검색 결과 복귀', card_names(panel)[:1] == ['신시아'])
    panel.get_by_role('button', name='제목', exact=True).click()
    main_text = panel.locator('main').inner_text()
    check('범위 제목: 결과 없음 안내', '제목에서' in main_text and '찾지 못했어요' in main_text)
    panel.get_by_role('button', name='내용', exact=True).click()
    check('범위 내용: 다시 찾음', card_names(panel)[:1] == ['신시아'])
    panel.get_by_role('button', name='제목+내용', exact=True).click()

    # 홈 → 고정 항목 + 묶음 열기 → 목차 이동
    panel.locator('#query').fill('')
    home = card_names(panel)
    check('홈: 고정 항목이 맨 위', '카구라' in home[0] and len(home) == 6, ', '.join(home))
    panel.locator('main .card', has=page.locator('.name', has_text='캐릭터')).click()
    check('홈에서 캐릭터 묶음 열기', panel.locator('.entry').count() == 7)
    panel.locator('.toc button', has_text='실비아').click()
    page.wait_for_timeout(200)
    check('목차를 눌러 항목으로 이동', entry_in_view(page, '실비아'))

    # 최근 검색어: 선택해서 찾기·결과 클릭·Enter일 때만 남고, 글자를 칠 때는 남지 않는다.
    panel.get_by_role('button', name='← 목록').click()  # 검색창은 이미 비어 있으므로 목록 버튼으로 홈에 돌아간다.
    recent = lambda: panel.locator('.recent .chip').all_text_contents()
    check('최근 검색어: 선택·결과 클릭한 검색어만 최신순', recent() == ['빨간색', '무영검'], str(recent()))
    panel.locator('.recent .chip', has_text='무영검').click()
    check('최근 검색어 누르면 다시 검색', panel.locator('#query').input_value() == '무영검' and '카구라' in card_names(panel)[0])
    panel.locator('#query').fill('루미엘')
    panel.locator('#query').press('Enter')
    panel.locator('#query').fill('')
    check('Enter로 검색어 저장', recent()[:1] == ['루미엘'], str(recent()))
    panel.get_by_role('button', name='지우기').click()
    check('최근 검색어 지우기', panel.locator('.recent').count() == 0)

    # 단축키 Ctrl+Shift+F
    panel.get_by_role('button', name='접기').click()
    select_text(page, '무영검')
    page.keyboard.press('Control+Shift+F')
    check('단축키: 패널 열고 선택한 단어로 검색', panel.locator('aside').is_visible()
          and panel.locator('#query').input_value() == '무영검' and '카구라' in card_names(panel)[0])
    page.evaluate('getSelection().removeAllRanges()')
    panel.get_by_role('button', name='접기').click()
    page.keyboard.press('Control+Shift+F')
    focused = page.evaluate("document.querySelector('#zeta-lore-finder').shadowRoot.activeElement?.id")
    check('단축키: 선택이 없으면 패널 열고 검색창으로 이동', panel.locator('aside').is_visible() and focused == 'query', str(focused))
    ctx.close()

    # ── 2) 설정집이 없는 플롯 ──
    ctx, page, panel = open_plot(browser, EOS)
    status = panel.locator('#status')
    expect(status).to_contain_text('항목', timeout=20000)
    check('Escape from Seoul: 설정집 없음 → 프로필로 연결', '설정집 없음' in status.inner_text() and '6항목' in status.inner_text(), status.inner_text())
    check('Escape from Seoul: 홈에 소개·캐릭터', card_names(panel) == ['프로필 소개', '캐릭터'], ', '.join(card_names(panel)))
    panel.locator('#query').fill('그레이 울프')
    check('Escape from Seoul: 세력 이름 → 세이블', card_names(panel)[:1] == ['세이블'], ', '.join(card_names(panel)))
    panel.locator('main .card').first.click()
    page.wait_for_timeout(300)
    check('Escape from Seoul: 캐릭터 소개에서 강조', panel.locator('.entry mark').first.inner_text() == '그레이 울프')
    page.screenshot(path=str(OUT / 'panel-profile-eos.png'))
    ctx.close()

    ctx, page, panel = open_plot(browser, LUV)
    status = panel.locator('#status')
    expect(status).to_contain_text('항목', timeout=20000)
    panel.locator('main .card', has=page.locator('.name', has_text='프로필 소개')).click()
    secs = [n.strip() for n in panel.locator('.entry .name').all_text_contents()]
    check('재워 주실 수 있어요: 소개 글을 제목별로 나눔', secs == ['Luv4U', '세계관', '현재상황'], ', '.join(secs))
    body = panel.locator('.entry').first.locator('.body').inner_text()
    check('재워 주실 수 있어요: 인용·제목 기호 제거', not body.lstrip().startswith('>') and '#' not in body)
    panel.locator('#query').fill('메인래퍼')
    check('재워 주실 수 있어요: 메인래퍼 → 루시', card_names(panel)[:1] == ['루시'])
    panel.locator('#query').fill('KP엔터테인먼트')
    check('재워 주실 수 있어요: 소개 본문 검색', card_names(panel)[:1] == ['Luv4U'])
    page.screenshot(path=str(OUT / 'panel-profile-luv.png'))
    ctx.close()

    # ── 3) 노출 등급 라벨로 숨겨진 플롯(벨카리온) ──
    ctx, page, panel = open_plot(browser, BELCA)
    expect(panel.locator('#status')).to_contain_text('노출 등급', timeout=20000)
    check('숨겨진 플롯·비로그인: 로그인 후 채팅방에서 열라고 안내', '채팅방에서' in panel.locator('#status').inner_text(), panel.locator('#status').inner_text())
    ctx.close()

    # 실제 제타 앱은 형식이 틀린 TOKEN 쿠키를 지워 버리므로, 제타 앱이 돌지 않는 빈 페이지를 같은 주소에 띄워 확인한다.
    # 플롯 요청은 실제 API로 보내고 Authorization 헤더만 기록한다.
    plot_auth = []

    def record_plot(route):
        if route.request.method == 'GET':
            plot_auth.append(route.request.headers.get('authorization'))
        route.continue_()

    ctx = browser.new_context(viewport={'width': 1400, 'height': 900})
    ctx.add_cookies([{'name': 'TOKEN', 'value': 'expired-token', 'domain': 'zeta-ai.io', 'path': '/'}])
    ctx.route(profile(BELCA), lambda r: r.fulfill(content_type='text/html; charset=utf-8', body='<html><body></body></html>'))
    ctx.route(f'https://api.zeta-ai.io/v1/plots/{BELCA}', record_plot)
    page = ctx.new_page()
    page.goto(profile(BELCA))
    inject(page)
    panel = page.locator('#zeta-lore-finder')
    expect(panel.locator('#status')).to_contain_text('노출 등급', timeout=20000)
    check('숨겨진 플롯: 토큰을 보내고, 만료(401)면 토큰 없이 재시도', plot_auth[:2] == ['Bearer expired-token', None], str(plot_auth))
    ctx.close()

    # 숨겨진 플롯의 채팅방: 플롯 정보 API는 실제로 404(숨김)이고, 채팅방 정보에 담긴 플롯 데이터로 대신한다.
    # 채팅방 응답은 테스트용으로 만든 가짜 데이터다(제작자 원문을 저장소에 넣지 않는다).
    HIDDEN_ROOM = '22222222-3333-4444-8555-666666666666'
    fake_hidden_plot = {
        'id': BELCA, 'name': '숨겨진 테스트 플롯', 'characters': [{'name': '아델리아', 'description': None}],
        'lorebooks': [{'id': 'test-lorebook', 'title': '테스트 세계관', 'items': [
            {'id': 't1', 'name': '검술체계', 'keywords': ['검술', '소드'], 'sequence': 0,
             'content': '검술은 소드 비기너, 소드 엑스퍼트, 소드 마스터로 나뉜다.'},
            {'id': 't2', 'name': '마법체계', 'keywords': ['마법', '서클'], 'sequence': 1,
             'content': '마법은 1서클부터 8서클까지 있다.'},
        ]}],
    }
    cors = {'access-control-allow-origin': 'https://zeta-ai.io', 'access-control-allow-headers': 'authorization',
            'access-control-allow-methods': 'GET'}

    def fake_hidden_room(route):
        if route.request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors)
        else:
            route.fulfill(status=200, headers=cors, json={'id': HIDDEN_ROOM, 'plot': fake_hidden_plot})

    ctx = browser.new_context(viewport={'width': 1400, 'height': 900})
    ctx.add_cookies([{'name': 'TOKEN', 'value': 'fake-token', 'domain': 'zeta-ai.io', 'path': '/'}])
    ctx.route(f'https://zeta-ai.io/ko/rooms/{HIDDEN_ROOM}', lambda r: r.fulfill(
        content_type='text/html; charset=utf-8', body='<html><body><p>소드 엑스퍼트가 되려면 얼마나 걸려?</p></body></html>'))
    ctx.route(f'https://api.zeta-ai.io/v1/rooms/{HIDDEN_ROOM}', fake_hidden_room)
    page = ctx.new_page()
    page.goto(f'https://zeta-ai.io/ko/rooms/{HIDDEN_ROOM}')
    inject(page)
    panel = page.locator('#zeta-lore-finder')
    expect(panel.locator('#status')).to_contain_text('항목', timeout=20000)
    st = panel.locator('#status').inner_text()
    check('숨겨진 플롯의 채팅방: 채팅방 정보로 설정집 표시', '채팅방 정보에서 불러옴' in st and '2항목' in st, st)
    select_text(page, '소드 엑스퍼트')
    panel.locator('#find').click()
    check('숨겨진 플롯의 채팅방: 선택어 검색', card_names(panel)[:1] == ['검술체계'], ', '.join(card_names(panel)))
    page.screenshot(path=str(OUT / 'room-hidden-plot.png'))
    ctx.close()

    # ── 4) 채팅방 흐름 (가짜 채팅방 + 실제 설정 API) ──
    seen_auth = []

    def fake_room(route):
        route.fulfill(content_type='text/html; charset=utf-8',
                      body='<html><body style="background:#111;color:#eee;font:16px sans-serif;padding:40px">'
                           '<p id="msg">이브가 고개를 저었다. "그레이 울프 쪽 구역은 피해서 가자."</p></body></html>')

    def fake_plot_id(route):
        cors = {'access-control-allow-origin': 'https://zeta-ai.io',
                'access-control-allow-headers': 'authorization',
                'access-control-allow-methods': 'GET'}
        if route.request.method == 'OPTIONS':
            route.fulfill(status=204, headers=cors)
            return
        auth = route.request.headers.get('authorization')
        seen_auth.append(auth)
        if auth != 'Bearer fake-token':
            route.fulfill(status=401, headers=cors, json={'code': 'UNAUTHORIZED'})
        else:
            route.fulfill(status=200, headers=cors, json={'plotId': EOS})

    for with_token in (True, False):
        ctx = browser.new_context(viewport={'width': 1400, 'height': 900})
        if with_token:
            ctx.add_cookies([{'name': 'TOKEN', 'value': 'fake-token', 'domain': 'zeta-ai.io', 'path': '/'}])
        ctx.route(ROOM_URL, fake_room)
        ctx.route(f'https://api.zeta-ai.io/v1/rooms/{ROOM_ID}/plot-id', fake_plot_id)
        page = ctx.new_page()
        page.goto(ROOM_URL)
        inject(page)
        panel = page.locator('#zeta-lore-finder')
        status = panel.locator('#status')
        if with_token:
            # 가짜 토큰은 실제 플롯 API에서 401이 나므로, 토큰 없이 재시도하는 경로로 연결된다.
            expect(status).to_contain_text('항목', timeout=20000)
            check('채팅방: 토큰으로 플롯 ID 조회 후 연결', 'Escape from Seoul' in status.inner_text(), status.inner_text())
            check('채팅방: Authorization 헤더 전달', 'Bearer fake-token' in seen_auth, str(seen_auth))
            select_text(page, '그레이 울프')
            panel.locator('#find').click()
            check('채팅방: 선택어 검색', card_names(panel)[:1] == ['세이블'], ', '.join(card_names(panel)[:3]))
            page.screenshot(path=str(OUT / 'room-flow.png'))
        else:
            expect(status).to_contain_text('찾지 못했어요', timeout=20000)
            check('토큰 없음: 직접 연결 안내', panel.locator('#connect').is_visible(), status.inner_text())
            panel.locator('#plot-input').fill(profile(CHIL))
            panel.get_by_role('button', name='연결').click()
            expect(status).to_contain_text('항목', timeout=20000)
            check('토큰 없음: 플롯 주소로 직접 연결', '칠성' in status.inner_text(), status.inner_text())
        ctx.close()

    browser.close()

(OUT / 'panel-report.json').write_text(json.dumps(checks, ensure_ascii=False, indent=2), encoding='utf-8')
failed = [c for c in checks if not c['ok']]
print(f'\n{len(checks) - len(failed)}/{len(checks)} passed')
sys.exit(1 if failed else 0)
