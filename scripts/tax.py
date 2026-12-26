"""產生報稅、繳稅日期：data/tax.json 給 app 用，data/tax/*.ics 給手機行事曆訂閱。
改了日期（例如財政部公告延長）就填 CHANGED，再執行 python3 scripts/tax.py。
截止日遇假日順延到下一個上班日；十年內會碰到截止日的國定假日只有勞動節。"""
import json, sys
from datetime import date, timedelta
from pathlib import Path

YEARS = range(2027, 2037)
SITE = 'https://allenwu09879-arch.github.io/finance-app/'
# 官方公告和規則不同時填這裡：(代號, 西元年): 截止日
CHANGED = {}
# 代號, 名稱, 訂閱分組, 動作, 開始(月,日), 截止(月,日)
TAXES = [
    ('income', '綜合所得稅', 'income', '申報', (5, 1), (5, 31)),
    ('plate', '使用牌照稅', 'car', '繳納', (4, 1), (4, 30)),
    ('road', '公路養管費（原汽燃費）', 'car', '繳納', (7, 1), (7, 31)),
    ('house', '房屋稅', 'home', '繳納', (5, 1), (5, 31)),
    ('land', '地價稅', 'home', '繳納', (11, 1), (11, 30)),
]
GROUPS = {'income': '報稅提醒（綜合所得稅）', 'car': '報稅提醒（汽機車）', 'home': '報稅提醒（房屋土地）'}


def labor_day_off(year):
    """勞動節放假日：遇週六提前到週五，遇週日延到週一。"""
    d = date(year, 5, 1)
    return {d, d + timedelta({5: -1, 6: 1}.get(d.weekday(), 0))}


def deadline(year, month, day):
    d, off = date(year, month, day), labor_day_off(year)
    while d.weekday() >= 5 or d in off:
        d += timedelta(1)
    return d


def rounds():
    out = []
    for y in YEARS:
        for k, name, g, act, a, b in TAXES:
            end = CHANGED.get((k, y)) or deadline(y, *b)
            out.append({'k': k, 'g': g, 'y': y, 'a': date(y, *a).isoformat(), 'b': end.isoformat()})
    return sorted(out, key=lambda r: (r['a'], r['b']))


def fold(line):
    """iCalendar 每行最多 75 bytes，超過要折行。"""
    out, cur = [], ''
    for ch in line:
        if len((cur + ch).encode()) > 73:
            out.append(cur)
            cur = ' '
        cur += ch
    return '\r\n'.join(out + [cur])


def event(uid, day, title, note, alarms):
    text = lambda s: s.replace('\\', '\\\\').replace(',', '\\,').replace(';', '\\;').replace('\n', '\\n')
    L = ['BEGIN:VEVENT', f'UID:{uid}@allen-finance-app', 'DTSTAMP:20261227T000000Z',
         f'DTSTART;VALUE=DATE:{day:%Y%m%d}', f'DTEND;VALUE=DATE:{day + timedelta(1):%Y%m%d}',
         'SUMMARY:' + text(title), 'DESCRIPTION:' + text(note), 'TRANSP:TRANSPARENT']
    for trigger in alarms:
        L += ['BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + text(title), 'TRIGGER:' + trigger, 'END:VALARM']
    return L + ['END:VEVENT']


# 全天行程從 0 點起算：這三個分別是一週前、前一天、當天的早上 9 點
WEEK, EVE, SAME = '-P6DT15H', '-PT15H', 'PT9H'


def calendar(group, rows):
    L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Allen//Tax//ZH-TW', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
         'X-WR-CALNAME:' + GROUPS[group], 'REFRESH-INTERVAL;VALUE=DURATION:P1D', 'X-PUBLISHED-TTL:P1D']
    info = {t[0]: t for t in TAXES}
    for r in rows:
        if r['g'] != group:
            continue
        name, act = info[r['k']][1], info[r['k']][3]
        a, b = date.fromisoformat(r['a']), date.fromisoformat(r['b'])
        span = f'{a.month}/{a.day}～{b.month}/{b.day}'
        note = f'{r["y"] - 1911}年{act}期間 {span}。日期依固定規則推算，以主管機關當年公告為準。\n{SITE}#tax'
        L += event(f'{r["k"]}-{r["y"]}-open', a, f'{a.month}/{a.day} 開始{act}{name}（到 {b.month}/{b.day}）', note, [WEEK, SAME])
        L += event(f'{r["k"]}-{r["y"]}-end', b, f'{name}{act}截止日（{b.month}/{b.day}）', note, [WEEK, EVE])
    return '\r\n'.join(map(fold, L + ['END:VCALENDAR'])) + '\r\n'


if __name__ == '__main__':
    data = Path(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).parent.parent / 'data')
    rows = rounds()
    (data / 'tax').mkdir(parents=True, exist_ok=True)
    (data / 'tax.json').write_text('{"rounds":[\n' + ',\n'.join(json.dumps(r) for r in rows) + '\n]}\n')
    for g in GROUPS:
        (data / 'tax' / f'{g}.ics').write_bytes(calendar(g, rows).encode())
