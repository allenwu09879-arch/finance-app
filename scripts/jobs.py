"""抓勞動部「台灣就業通」公開職缺，挑出保險通路、教育訓練、IC，寫成 jobs.json 給職涯專區讀。只用標準函式庫。
用法：python3 scripts/jobs.py 輸出檔 [上一次的 jobs.json]
資料來源：https://data.gov.tw/dataset/44062（政府資料開放授權條款第 1 版）"""
import datetime, json, re, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor

API = 'https://free.taiwanjobs.gov.tw/webservice_taipei/Webservice.ashx?'
LIMIT = 1000        # 對方規定每次最多 1000 筆
MAX_AGE = 365       # 超過一年沒更新的職缺多半已經沒在徵，不列
# 全台三碼郵遞區號（不存在的區號會回傳 0 筆，不影響結果）
ZIPS = ('100 103-106 108 110-112 114-116 200-212 220-224 226-228 231-239 241-244 247-249 251-253 260-270 272 300 302-308 310-315 '
        '320 324-328 330 333-338 350-354 356-358 360-369 400-404 406-408 411-414 420-424 426-429 432-439 500 502-516 520-530 '
        '540-542 544-546 551-553 555-558 600 602-608 611-616 621-625 630-638 640 643 646-649 651-655 700-702 704 708-727 730-737 '
        '741-745 800-807 811-815 820-833 840 842-849 851 852 880-885 890-896 900-909 911-913 920-929 931 932 940-947 950-959 961-966 '
        '970-979 981-983')

INS = r'保險|壽險|產險|人壽|保經|保代|銀保|insurance'
CHANNEL = r'通路|輔銷|銀保|銀行保險|bancassurance'
SALES = r'保險業務員|業務員|展業|增員|電話行銷|電銷|e顧問|壽險顧問|財務顧問|理財顧問|理財規劃|財務規劃|儲備(主管|幹部)|通訊處|承攬'

def has(p, s):
    return re.search(p, s, re.I) is not None

def classify(title, company, kind='', desc=''):
    """回傳類別清單；不要的職缺回傳空清單。kind 是台灣就業通的職務類別。"""
    if not has(INS, title + ' ' + company) or has(SALES, title + ' ' + kind):
        return []
    if has(r'(?<![A-Za-z])IC(?![A-Za-z])|insurance\s*consultant|駐點|駐行|銀行.{0,6}保險顧問|保險顧問.{0,6}銀行', title):
        return ['ic']
    if has(CHANNEL, title):
        both = title + ' ' + desc
        cats = [c for c, p in (('bank', r'銀行|銀保|金融通路|bancassurance'), ('broker', r'經代|保代|保經|經紀人')) if has(p, both)]
        return cats or ['channel']
    if has(r'教育訓練|訓練|培訓|講師|trainer', title):
        return ['train']
    return []

def parse(xml):
    out = []
    for d in re.findall(r'<Data>(.*?)</Data>', xml, re.S):
        out.append({k: v.strip() for k, v in re.findall(r'<([A-Z0-9_]+)（[^>]*?）><!\[CDATA\[(.*?)\]\]></', d, re.S)})
    return out

def get(**p):
    req = urllib.request.Request(API + urllib.parse.urlencode({'count': LIMIT, **p}), headers={'User-Agent': 'Mozilla/5.0 (compatible; daily-job-list)'})
    for i in range(3):
        try:
            with urllib.request.urlopen(req, timeout=90) as r:
                return parse(r.read().decode('utf-8-sig', 'replace'))
        except Exception as e:
            print('retry', p, e, file=sys.stderr)
            time.sleep(3 * (i + 1))
    return None

def fetch_zip(z):
    rows = get(zipno=z)
    if rows is not None and len(rows) >= LIMIT:   # 這一區超過上限，改成一個職類一個職類查
        parts = [get(zipno=z, jobno='%02d' % j) for j in range(1, 23)]
        return None if any(x is None for x in parts) else [r for x in parts for r in x]
    return rows

def salary(r):
    lo, hi = (int(v) if v.isdigit() else 0 for v in (r.get('NT_L', ''), r.get('NT_U', '')))
    if not lo:
        return re.sub(r'依學經歷、證照核薪.*4\s*萬元以上.*', '面議（4 萬以上）', r.get('SALARYCD', ''))[:40]
    return f"{r.get('SALARYCD', '')} {lo:,}" + (f'–{hi:,}' if hi > lo else ' 起' if not hi else '')

def pick(rows, today, first):
    old = (today - datetime.timedelta(days=MAX_AGE)).strftime('%Y%m%d')
    now, seen = today.strftime('%Y%m%d'), {}
    for r in rows:
        url, title, upd, stop = (r.get(k, '') for k in ('URL_QUERY', 'OCCU_DESC', 'TRANDATE', 'STOP_DATE'))
        cats = classify(title, r.get('COMPNAME', ''), r.get('CJOB_NAME2', ''), r.get('JOB_DETAIL', ''))
        if not cats or not url.startswith('https://') or upd < old or (stop.isdigit() and stop < now):
            continue
        seen[url] = {'title': title, 'org': r.get('COMPNAME', ''), 'city': r.get('CITYNAME', ''), 'pay': salary(r), 'exp': r.get('EXPERIENCE', ''),
                     'edu': r.get('EDGRDESC', ''), 'cats': cats, 'upd': upd, 'stop': stop, 'url': url, 'first': first.get(url, now)}
    return sorted(seen.values(), key=lambda x: (x['first'], x['upd'], x['url']), reverse=True)

def main(out, prev=None):
    first = {}
    try:
        first = {x['url']: x['first'] for x in json.load(open(prev, encoding='utf-8'))['items']}
    except Exception:
        pass
    zips = [str(z) for a in ZIPS.split() for z in range(int(a.split('-')[0]), int(a.split('-')[-1]) + 1)]
    with ThreadPoolExecutor(5) as ex:
        got = list(ex.map(fetch_zip, zips))
    bad = [z for z, r in zip(zips, got) if r is None]
    rows = [r for x in got for r in x or []]
    # 抓不完整就不要覆蓋昨天的結果
    if len(bad) > 5 or len(rows) < 5000:
        sys.exit(f'資料不完整：{len(bad)} 區失敗，共 {len(rows)} 筆')
    today = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(hours=8)).date()
    items = pick(rows, today, first)
    json.dump({'t': int(time.time()), 'total': len(rows), 'items': items}, open(out, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    print(len(rows), '筆職缺，符合', len(items), '筆，失敗區', bad)

if __name__ == '__main__':
    main(*sys.argv[1:3])
