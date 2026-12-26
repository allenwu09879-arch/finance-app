"""抓文化部與觀光署公開的全台活動，合併、分類後寫成 life.json 給生活專區讀。只用標準函式庫。
用法：python3 scripts/life.py 輸出檔 [上一次的 life.json]
資料來源（政府資料開放授權條款第 1 版）：文化部藝文活動 https://data.gov.tw/dataset/6012 等、觀光署活動 https://data.gov.tw/dataset/7778"""
import datetime, html, io, json, re, sys, time, urllib.request, zipfile

CULTURE = 'https://cloud.culture.tw/frontsite/trans/SearchShowAction.do?method=doFindTypeJ&category='
TOURISM = 'https://media.taiwan.net.tw/XMLReleaseAll_public/v2.0/Zh_tw/Event-json.zip'
# 文化部的類別代碼 → 生活專區的分類。競賽(13)、徵選(14)是報名比賽，不列
KIND = {'1': 'music', '5': 'music', '17': 'music', '2': 'stage', '3': 'stage', '11': 'stage', '6': 'expo', '4': 'kids',
        '8': 'film', '7': 'talk', '19': 'talk', '200': 'talk', '15': '', '16': ''}
# 沒有明確類別的活動（觀光署、文化部「其他」）用名稱判斷，由上往下第一個符合的為準
WORDS = [('fest', r'市集|園遊會|年貨|美食|咖啡|啤酒|小吃|農特產|伴手禮|商圈|購物'),
         ('sport', r'馬拉松|路跑|健行|單車|自行車|登山|步道|騎|泳|露營|運動|球賽|鐵人|風箏|衝浪|划|賞鳥|賞鯨|熱氣球|走讀|小旅行|導覽'),
         ('kids', r'親子|兒童|童玩|寶寶|繪本|小朋友'),
         ('film', r'電影|影展|放映|影片欣賞'),
         ('music', r'音樂|演唱會|樂團|交響|合唱|獨奏|爵士|歌'),
         ('stage', r'舞蹈|舞團|戲劇|劇團|戲曲|布袋戲|歌仔戲|相聲|馬戲|表演'),
         ('expo', r'特展|展覽|個展|聯展|雙年展|博覽會|美術|畫展|書展|展'),
         ('talk', r'講座|工作坊|研習|課程|論壇|分享會|體驗營|讀書會|DIY'),
         ('fest', r'節|祭|慶|燈會|花季|花海|煙火|跨年|嘉年華|繞境|廟會|耶誕|聖誕|季|宋江陣|獅甲|媽祖|城隍|派對|趴|賞櫻|賞楓|賞鷹')]
LONG = 300   # 一次展出或進行超過這麼多天的，另外放「常設長期」，才不會蓋過近期活動
SKIP = r'延期|取消|停辦|月月抽|APP$|online'   # 不辦了、抽獎和線上課程不列
CITY = '臺北市 新北市 基隆市 桃園市 新竹市 新竹縣 苗栗縣 臺中市 彰化縣 南投縣 雲林縣 嘉義市 嘉義縣 臺南市 高雄市 屏東縣 宜蘭縣 花蓮縣 臺東縣 澎湖縣 金門縣 連江縣'.split()

# 地址只寫鄉鎮市時用來補縣市（只放不會重複的）
TOWN = {'花蓮市': '花蓮縣', '臺東市': '台東縣', '宜蘭市': '宜蘭縣', '羅東鎮': '宜蘭縣', '彰化市': '彰化縣', '鹿港鎮': '彰化縣', '南投市': '南投縣', '埔里鎮': '南投縣',
        '屏東市': '屏東縣', '斗六市': '雲林縣', '苗栗市': '苗栗縣', '頭份市': '苗栗縣', '竹北市': '新竹縣', '馬公市': '澎湖縣'}

def get(url):
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (compatible; daily-event-list)'})
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                b = r.read()
            if url.endswith('.zip'):
                b = zipfile.ZipFile(io.BytesIO(b)).read('EventList.json')
            return json.loads(b.decode('utf-8-sig', 'replace'), strict=False)
        except Exception as e:
            print('retry', url, e, file=sys.stderr)
            time.sleep(4 * (i + 1))
    return None

def clean(s, n=0):
    s = re.sub(r'<[^>]*>', ' ', html.unescape(str(s or '')))
    s = re.sub(r'\s+', ' ', html.unescape(s)).strip()
    return s[:n - 1] + '…' if n and len(s) > n else s

def day(s):
    m = re.match(r'(20\d\d)\D?(\d\d?)\D?(\d\d?)', str(s or ''))
    try:
        return datetime.date(*map(int, m.groups())).strftime('%Y%m%d') if m else ''
    except ValueError:
        return ''

def city(*texts):
    """依序從地址、地點名稱找縣市；找不到回傳空字串。"""
    for t in texts:
        t = str(t or '').replace('台', '臺').replace('桃園縣', '桃園市')
        hit = sorted((t.find(c), c) for c in CITY if c in t)
        if hit:
            return hit[0][1].replace('臺', '台')
        for k, v in TOWN.items():
            if k in t:
                return v
    return ''

def long(ss):
    d = lambda x: datetime.datetime.strptime(x, '%Y%m%d')
    return len(ss) == 1 and (d(ss[0][1]) - d(ss[0][0])).days >= LONG

def link(*urls):
    return next((u.strip() for u in urls if isinstance(u, str) and re.match(r'https?://[^\s"<>]+$', u.strip())), '')

def guess(title):
    return next((k for k, p in WORDS if re.search(p, title, re.I)), 'other')

def culture(rows, code, now):
    for r in rows:
        title = clean(r.get('title'), 80)
        towns = {}
        for s in r.get('showInfo') or []:
            a = day(s.get('time')) or day(r.get('startDate'))
            b = max(day(s.get('endTime')) or a, a)
            if not a or b < now:
                continue
            addr, place = clean(s.get('location'), 80), clean(s.get('locationName'), 40)
            t = towns.setdefault(city(addr, place, title), {'ss': set(), 'place': place, 'addr': addr, 'price': ''})
            t['price'] = t['price'] or clean(s.get('price'), 60) or ('需購票' if s.get('onSales') == 'Y' else '')
            m = re.search(r' (\d\d:\d\d)', str(s.get('time') or ''))
            # 每一場是 (開始日, 結束日, 時間)；只有當天結束、有寫時間的才記時間
            t['ss'].add((a, b, m[1] if m and m[1] != '00:00' and a == b else ''))
        # 巡迴的活動，一個縣市算一筆
        for c, t in towns.items():
            yield {'id': f"c{r.get('UID')}{c}", 't': title, 'k': KIND[code] or guess(title), 'c': c, 'p': t['place'], 'a': t['addr'], 's': sorted(t['ss'])[:40],
                   'fee': t['price'], 'd': clean(r.get('descriptionFilterHtml'), 160), 'u': link(r.get('webSales'), r.get('sourceWebPromote'))}

def tourism(data, now):
    for r in data['Events']:
        a, b = day(r.get('StartDateTime')), day(r.get('EndDateTime'))
        if not a or (b or a) < now or r.get('EventStatus') in ('EventCancelled', 'EventPostponed'):
            continue
        ad, where = r.get('PostalAddress') or {}, (r.get('LocatedCities') or [{}])[0]
        title, street = clean(r.get('EventName'), 80), clean(ad.get('StreetAddress'), 80)
        c = city(ad.get('City'), where.get('City'), street, title)
        fee = clean(r.get('FeeInfo'), 60) or ('免費' if r.get('IsAccessibleForFree') == 1 else '')
        yield {'id': 't' + str(r.get('EventID')), 't': title, 'k': guess(title), 'c': c, 'p': clean(where.get('Name'), 40) or street[:40],
               'a': street if city(street) else c + clean(ad.get('Town')) + street, 's': [(a, max(b or a, a), '')], 'fee': fee, 'd': clean(r.get('Description'), 160), 'u': link(r.get('WebsiteURL'))}

def merge(rows, first, now):
    """同縣市同名的活動只留一筆；first 記住每筆第一次出現的日子，用來標「新」。"""
    seen = {}
    for x in rows:
        if not x['t'] or re.search(SKIP, x['t'], re.I) or x['p'] == '線上活動':
            continue
        key = (re.sub(r'\W', '', x['t']).lower(), x['c'])
        old = seen.get(key)
        if old:
            if old['id'][0] == x['id'][0]:   # 兩個來源都有時以文化部的場次為準
                old['s'] = sorted({*old['s'], *x['s']})[:40]
            for f in ('p', 'a', 'fee', 'd', 'u'):
                old[f] = old[f] or x[f]
        else:
            seen[key] = x
    for x in seen.values():
        if long(x['s']) or re.search('常設|常態', x['t']):
            x['k'] = 'perm'
        x['f'] = first.get(x['id'], now)
    return sorted(seen.values(), key=lambda x: (x['s'][0][0], x['id']))

def main(out, prev=None):
    first = {}
    try:
        first = {x['id']: x['f'] for x in json.load(open(prev, encoding='utf-8'))['items']}
    except Exception:
        pass
    now = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=8)).strftime('%Y%m%d')
    rows, bad = [], []
    for code in KIND:
        got = get(CULTURE + code)
        if isinstance(got, list):
            rows += culture(got, code, now)
        else:
            bad.append('文化部' + code)
        time.sleep(1)
    try:
        rows += tourism(get(TOURISM), now)
    except (TypeError, KeyError):
        bad.append('觀光署')
    items = merge(rows, first, now)
    # 抓不完整就不要覆蓋昨天的結果
    if bad or len(items) < 100:
        sys.exit(f'資料不完整：{bad} 失敗，共 {len(items)} 筆')
    json.dump({'t': int(time.time()), 'items': items}, open(out, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    n = {}
    for x in items:
        n[x['k']] = n.get(x['k'], 0) + 1
    print(len(items), '個活動', n, '沒有縣市', sum(not x['c'] for x in items), '沒有連結', sum(not x['u'] for x in items))

if __name__ == '__main__':
    main(*sys.argv[1:3])
