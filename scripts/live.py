"""抓即時（延遲）行情，寫成 live.json；走勢曲線寫成同資料夾的 hist.json。給 app 讀，只用標準函式庫。"""
import json, os, re, sys, time, urllib.request, urllib.parse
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
                    'time': m.get('regularMarketTime'), 'off': off, 'tz': m.get('exchangeTimezoneName')}
        except Exception as e:
            err = e
            time.sleep(2 * (i + 1))
    print('fail', sym, err, file=sys.stderr)
    return None

def closes(sym, rng, iv):
    """[(時間, 收盤價)]，去掉缺值；失敗回傳空的。"""
    url = 'https://query1.finance.yahoo.com/v8/finance/chart/%s?range=%s&interval=%s' % (urllib.parse.quote(sym), rng, iv)
    for i in range(2):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'}), timeout=20) as r:
                res = json.load(r)['chart']['result'][0]
            off = res['meta'].get('gmtoffset') or 0
            cl = ((res.get('indicators') or {}).get('quote') or [{}])[0].get('close') or []
            return [(t, c, (t + off) // 86400) for t, c in zip(res.get('timestamp') or [], cl) if isinstance(c, (int, float))]
        except Exception:
            time.sleep(2 * (i + 1))
    print('fail hist', sym, rng, file=sys.stderr)
    return []

def history(sym, q):
    """d：最近一個交易日的走勢；y：近一年每日收盤；w：近五年每週收盤。日期是 1970/1/1 起的天數。"""
    sig = lambda v: float('%.6g' % v)
    o = {}
    d = closes(sym, '1d', '5m')
    if len(d) > 1:
        n = -(-len(d) // 80)
        d = d[:-1][::n] + d[-1:]
        o['d'] = {'v': [sig(x[1]) for x in d], 'a': d[0][0], 'b': d[-1][0]}
        o['d']['v'][-1] = sig(q['price'])
        if q['prev']:
            o['d']['p'] = sig(q['prev'])
    for k, rng, iv in (('y', '1y', '1d'), ('w', '5y', '1wk')):
        by = {x[2]: x[1] for x in closes(sym, rng, iv)}
        if len(by) > 1:
            # 最後一點用最新報價，曲線終點才會和畫面上的數字一致
            last = max(by)
            by[max(last, (q['time'] + q['off']) // 86400) if k == 'y' and q['time'] else last] = q['price']
            o[k] = {'v': [sig(v) for v in by.values()], 't': list(by)}
    return o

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
                    return code, pack(q, unit, 2, False), s, q
            return code, None, None, None
        wres = list(ex.map(wq, codes[:30]))
        watch = {r[0]: r[1] for r in wres}
        want = [(f[0], f[1], fixed[f[0]]) for f in FIXED if fixed[f[0]]] + [(r[0].upper(), r[2], r[3]) for r in wres if r[1]]
        hist = dict(zip([w[0] for w in want], ex.map(lambda w: history(w[1], w[2]), want)))
    items = {name: pack(fixed[name], unit, d, n) for name, _, unit, d, n in FIXED}
    data = {'t': int(time.time()), 'src': 'Yahoo Finance（約延遲 15～20 分鐘）',
            'items': {k: v for k, v in items.items() if v},
            'watch': {k.upper(): v for k, v in watch.items() if v}}
    if not data['items']:
        sys.exit('no data')
    json.dump(data, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    json.dump({'t': data['t'], 's': {k: v for k, v in hist.items() if v}},
              open(os.path.join(os.path.dirname(os.path.abspath(out)), 'hist.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(data['items']), 'items,', len(data['watch']), 'watch')

if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'live.json')
