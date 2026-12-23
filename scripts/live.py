"""抓即時（延遲）行情，寫成 live.json 給 app 讀。只用標準函式庫。"""
import json, re, sys, time, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor

FIXED = [  # (app 裡的名稱, Yahoo 代號, 單位, 小數位, 是否中性)
    ('台股 加權指數', '^TWII', '點', 0, False),
    ('台積電', '2330.TW', '元', 0, False),
    ('美股 S&P 500', '^GSPC', '點', 0, False),
    ('那斯達克', '^IXIC', '點', 0, False),
    ('費城半導體', '^SOX', '點', 0, False),
    ('美元兌台幣', 'TWD=X', '台幣', 3, True),
    ('日圓兌台幣', 'JPYTWD=X', '台幣', 4, True),
    ('美元兌日圓', 'JPY=X', '日圓', 2, True),
    ('黃金', 'GC=F', '美元/盎司', 0, False),
    ('原油（WTI）', 'CL=F', '美元/桶', 2, False),
    ('美國 10 年期公債殖利率', '^TNX', '%', 3, True),
    ('比特幣', 'BTC-USD', '美元', 0, False),
]

def prev_close_1d(sym):
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/%s?range=1d&interval=5m' % urllib.parse.quote(sym)
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=20) as r:
            v = json.load(r)['chart']['result'][0]['meta'].get('chartPreviousClose')
        return v if isinstance(v, (int, float)) else None
    except Exception:
        return None

def quote(sym):
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/%s?range=5d&interval=1d' % urllib.parse.quote(sym)
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=20) as r:
                res = json.load(r)['chart']['result'][0]
            m = res['meta']
            ts = res.get('timestamp') or []
            cl = ((res.get('indicators') or {}).get('quote') or [{}])[0].get('close') or []
            p, mt, off = m.get('regularMarketPrice'), m.get('regularMarketTime') or 0, m.get('gmtoffset') or 0
            day = lambda t: (t + off) // 86400
            # 前一個交易日收盤：今天之前的最後一根日線；那根若缺資料，改用 1 天資料的「昨收」
            before = [c for t, c in zip(ts, cl) if day(t) < day(mt)]
            pc = before[-1] if before else None
            if not isinstance(pc, (int, float)):
                pc = prev_close_1d(sym)
            if not isinstance(p, (int, float)):
                return None
            return {'price': p, 'prev': pc if isinstance(pc, (int, float)) else None,
                    'time': m.get('regularMarketTime'), 'tz': m.get('exchangeTimezoneName')}
        except Exception as e:
            err = e
            time.sleep(2 * (i + 1))
    print('fail', sym, err, file=sys.stderr)
    return None

def fmt(v, d):
    return f'{v:,.{d}f}'

def pack(q, unit, d, neutral):
    if not q:
        return None
    o = {'value': fmt(q['price'], d), 'unit': unit, 'time': q['time']}
    if q['prev']:
        o['chg'] = round(q['price'] - q['prev'], max(d, 2))
        o['pct'] = round((q['price'] - q['prev']) / q['prev'] * 100, 2)
    if neutral:
        o['neutral'] = True
    return o

def watch_syms(code):
    c = code.strip().upper()
    if re.fullmatch(r'\d{4,6}[A-Z]?', c):
        return [c + '.TW', c + '.TWO'], '元'
    if re.fullmatch(r'[A-Z][A-Z.\-]{0,9}', c):
        return [c], '美元'
    return [], ''

def main(out):
    try:
        codes = [str(x['code']) for x in json.load(open('data/watchlist.json', encoding='utf-8'))['items'] if x.get('code')]
    except Exception:
        codes = ['0050', '00878', 'VOO', 'QQQ']
    with ThreadPoolExecutor(8) as ex:
        fixed = dict(zip([f[0] for f in FIXED], ex.map(lambda f: quote(f[1]), FIXED)))
        def wq(code):
            syms, unit = watch_syms(code)
            for s in syms:
                q = quote(s)
                if q:
                    return code, pack(q, unit, 2, False)
            return code, None
        watch = dict(ex.map(wq, codes[:30]))
    items = {name: pack(fixed[name], unit, d, n) for name, _, unit, d, n in FIXED}
    data = {'t': int(time.time()), 'src': 'Yahoo Finance（約延遲 15～20 分鐘）',
            'items': {k: v for k, v in items.items() if v},
            'watch': {k.upper(): v for k, v in watch.items() if v}}
    if not data['items']:
        sys.exit('no data')
    json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(data['items']), 'items,', len(data['watch']), 'watch')

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'live.json')
