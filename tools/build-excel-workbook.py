#!/usr/bin/env python3
"""
Builds the practice workbook for the free Excel course:
    excel/files/excel-course-practice.xlsx

It reads the same <xl-grid> spreadsheet examples that tools/build-pages.js draws on the
lesson pages (content/excel/NN-slug.html), and puts each lesson's examples on its own
sheet (L07, L08 ...). Typed data is copied in as real numbers, dates and text. Cells that
hold a formula in the lesson are left EMPTY, coloured blue with a dashed edge, and carry a
note with the lesson's result: that is where the learner writes the formula. Yellow cells
([y] in a grid) are inputs, as on the lesson pages. Results spilled by a dynamic array
formula (cells starting with ~) are left empty and white.

Run it after changing lessons:   python3 tools/build-excel-workbook.py
Needs openpyxl:                  pip install openpyxl
"""
import datetime as dt
import json
import os
import re
import sys

from openpyxl import Workbook
from openpyxl.comments import Comment
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.table import Table, TableStyleInfo

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
SRC = os.path.join(ROOT, 'content', 'excel')
SITE = 'https://nexuscadstudio.github.io/excel/'

GRID_RE = re.compile(r'<xl-grid\b([^>]*)>([\s\S]*?)</xl-grid>')
ATTR_RE = re.compile(r'([\w-]+)(?:="([^"]*)")?')
MONTHS = {m: i + 1 for i, m in enumerate(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])}

YELLOW = PatternFill('solid', fgColor='FFF2B3')     # an input you can change, as on the lesson page
BLUE = PatternFill('solid', fgColor='DCE9FB')       # write a formula here
BLUE_EDGE = Side(style='dashed', color='5B8DEF')
HEAD = PatternFill('solid', fgColor='E8F4ED')
GREEN = '107C41'
THIN = Side(style='thin', color='C9CDD6')


def col_index(ref):
    m = re.match(r'^([A-Z]{1,3})(\d+)$', (ref or 'A1').upper())
    if not m:
        raise ValueError('bad start="%s"' % ref)
    n = 0
    for ch in m.group(1):
        n = n * 26 + ord(ch) - 64
    return n, int(m.group(2))     # 1-based column, row


# ---------- Reading the lessons ----------
def lessons():
    files = sorted(f for f in os.listdir(SRC) if re.match(r'^\d+-[a-z0-9-]+\.html$', f))
    out = []
    for i, f in enumerate(files, 1):
        src = open(os.path.join(SRC, f), encoding='utf-8').read()
        m = re.match(r'^\s*<!--\s*(\{[\s\S]*?\})\s*-->', src)
        meta = json.loads(m.group(1))
        slug = re.sub(r'^\d+-', '', f[:-5])
        out.append(dict(n=i, slug=slug, title=meta['title'], module=meta['module'], grids=parse_grids(src)))
    return out


def parse_grids(src):
    grids = []
    for m in GRID_RE.finditer(src):
        # same rule as xlGrid() in build-pages.js: name="value", or a bare name meaning true
        attrs = {a.group(1): (True if a.group(2) is None else a.group(2)) for a in ATTR_RE.finditer(m.group(1))}
        rows = []
        for line in m.group(2).split('\n'):
            line = line.strip()
            if not line:
                continue
            rows.append([] if line == '-' else [c.strip() for c in line.split('|')])
        grids.append(dict(attrs=attrs, rows=rows))
    return grids


def parse_cell(raw):
    """Split a grid cell into its parts, like xlGrid() in tools/build-pages.js."""
    t = raw
    info = dict(selected=False, spill=False, fill=None, formula=None, shown='', text=False, bold=False)
    while True:                                   # the marks may come in any order
        m = re.match(r'^(!|~|\[([rgyb])\])\s*', t)
        if not m:
            break
        t = t[m.end():]
        if m.group(1) == '!':
            info['selected'] = True
        elif m.group(1) == '~':
            info['spill'] = True
        else:
            info['fill'] = m.group(2)
    f = re.match(r'^(=.*?)\s*→\s*(.*)$', t)
    shown = f.group(2) if f else t
    if f:
        info['formula'] = f.group(1)
    if re.match(r"^(\*\*)?'", shown):
        info['text'] = True
        shown = re.sub(r"^(\*\*)?'", r'\1', shown)
    if '**' in shown:
        info['bold'] = True
        shown = shown.replace('**', '')
    info['shown'] = shown
    return info


# ---------- Turning shown text into a typed value ----------
UNIT_RE = r'(mm⁴|mm|cm|m|kg|g|N|kN|MPa|GPa|h|hrs?|days?|pcs|N·mm)'


def typed_value(s, as_text=False):
    """Return (value, number_format) for the text shown in a cell."""
    if s == '':
        return None, None
    if as_text:
        return s, '@'
    if s in ('TRUE', 'FALSE'):
        return s == 'TRUE', None
    m = re.match(r'^(\d{1,2})-([A-Z][a-z]{2})-(\d{4})$', s)
    if m and m.group(2) in MONTHS:
        return dt.datetime(int(m.group(3)), MONTHS[m.group(2)], int(m.group(1))), 'd-mmm-yyyy'
    m = re.match(r'^(\d{1,2}):(\d{2})$', s)
    if m:
        return dt.time(int(m.group(1)), int(m.group(2))), 'hh:mm'
    m = re.match(r'^(KES\s?)?(-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?)(%)?(?:\s?' + UNIT_RE + r')?$', s)
    if m:
        kes, num, pct, unit = m.group(1), m.group(2), m.group(3), m.group(4)
        dec = len(num.split('.')[1]) if '.' in num else 0
        val = float(num.replace(',', ''))
        if pct:
            return val / 100, '0' + ('.' + '0' * dec if dec else '') + '%'
        if val == int(val) and dec == 0:
            val = int(val)
        body = ('#,##0' if ',' in num or kes else '0') + ('.' + '0' * dec if dec else '')
        if kes:
            return val, '"KES "' + body
        if unit:
            return val, body + '" ' + unit + '"'
        if ',' in num or (dec and num.endswith('0')):
            return val, body
        return val, None
    return s, None


# ---------- Building the workbook ----------
def sheet_title(lesson):
    return lesson['title'].split(':')[0][:60]


def place(lessons_list, mode='practice'):
    """mode 'practice': formula cells empty and yellow (the download).
       mode 'check': formula cells get their formula (used to test the lessons' numbers)."""
    wb = Workbook()
    start = wb.active
    start.title = 'Start here'
    placed = []   # (sheet name, lesson, grid, cells) for the checker
    tables = set()
    for les in lessons_list:
        grids = [g for g in les['grids'] if g['attrs'].get('practice') != 'no']
        if not grids:
            continue
        sheets = {}     # sheet name -> list of occupied rectangles
        for g in grids:
            a = g['attrs']
            c0, r0 = col_index(a.get('start'))
            width = max([len(r) for r in g['rows']] + [1])
            rect = (c0, r0, c0 + width - 1, r0 + len(g['rows']) - 1)
            base = 'L%02d' % les['n'] + (' ' + a['sheet'] if isinstance(a.get('sheet'), str) else '')
            name, k = base, 1
            while name in sheets and any(not (rect[2] < o[0] or rect[0] > o[2] or rect[3] < o[1] or rect[1] > o[3]) for o in sheets[name]):
                k += 1
                name = base + chr(96 + k)       # L08b, L08c ...
            if name not in sheets:
                sheets[name] = []
                ws = wb.create_sheet(name)
                ws.sheet_properties.tabColor = GREEN
                ws.sheet_view.zoomScale = 110
            ws = wb[name]
            sheets[name].append(rect)
            cells = []
            for ri, row in enumerate(g['rows']):
                for ci in range(width):
                    raw = row[ci] if ci < len(row) else ''
                    info = parse_cell(raw)
                    cell = ws.cell(row=r0 + ri, column=c0 + ci)
                    header = ri == 0 and not a.get('nohead')
                    if info['formula']:
                        if mode == 'practice':
                            cell.fill = BLUE
                            cell.border = Border(left=BLUE_EDGE, right=BLUE_EDGE, top=BLUE_EDGE, bottom=BLUE_EDGE)
                            note = Comment('Write a formula here (lesson %d).\nThe lesson\'s result: %s' % (les['n'], info['shown'] or '(empty)'), 'Nexus CAD Studio')
                            note.width, note.height = 220, 60
                            cell.comment = note
                            v, fmt = typed_value(info['shown'], info['text'])
                            if fmt and fmt != '@':
                                cell.number_format = fmt    # so the answer shows in the same format as the lesson
                        else:
                            cell.value = info['formula']
                        cells.append((cell.coordinate, info))
                    elif info['spill']:
                        if mode == 'check':
                            v, fmt = typed_value(info['shown'], info['text'])
                            cell.value = v
                        cells.append((cell.coordinate, info))
                    else:
                        v, fmt = typed_value(info['shown'], info['text'])
                        if isinstance(v, str) and v.startswith('='):
                            cell.value = v
                            cell.data_type = 's'            # shown as text, like '=2+3*4 in Excel
                        else:
                            cell.value = v
                        if fmt:
                            cell.number_format = fmt
                        if info['fill'] == 'y':
                            cell.fill = YELLOW
                    if header:
                        cell.font = Font(name='Calibri', bold=True)
                        if not a.get('table'):
                            cell.fill = HEAD
                            cell.border = Border(bottom=THIN)
                    elif info['bold']:
                        cell.font = Font(name='Calibri', bold=True)
            if isinstance(a.get('table'), str):
                if a['table'] in tables:
                    raise SystemExit('Table name %s is used twice (lesson %d): table names must be unique in a workbook' % (a['table'], les['n']))
                tables.add(a['table'])
                ref = '%s%d:%s%d' % (get_column_letter(rect[0]), rect[1], get_column_letter(rect[2]), rect[3])
                t = Table(displayName=a['table'], ref=ref)
                t.tableStyleInfo = TableStyleInfo(name='TableStyleMedium7', showRowStripes=True)
                ws.add_table(t)
            placed.append((name, les, g, cells))
        for name in sheets:
            ws = wb[name]
            for col in ws.columns:
                longest = 0
                for c in col:
                    if c.value is None:
                        continue
                    v = c.value
                    text = v.strftime('%d-%b-%Y') if isinstance(v, dt.datetime) else str(v)
                    longest = max(longest, len(text) + (6 if isinstance(v, (int, float)) and not isinstance(v, bool) else 0))
                ws.column_dimensions[col[0].column_letter].width = min(48, max(10, longest * 1.1 + 2))
            for c in range(1, 12):     # keep empty answer columns wide enough to type in
                letter = get_column_letter(c)
                if ws.column_dimensions[letter].width is None or ws.column_dimensions[letter].width < 12:
                    ws.column_dimensions[letter].width = 14
    write_start(start, lessons_list, wb.sheetnames[1:])
    return wb, placed


def write_start(ws, lessons_list, names):
    ws.sheet_properties.tabColor = '2E3192'
    ws.column_dimensions['A'].width = 14
    ws.column_dimensions['B'].width = 70
    ws['A1'] = 'Learn Excel from zero: practice workbook'
    ws['A1'].font = Font(name='Calibri', bold=True, size=18, color=GREEN)
    ws['A2'] = 'Free course by Nexus CAD Studio: ' + SITE
    ws['A2'].hyperlink = SITE
    ws['A2'].font = Font(name='Calibri', color='1F4FD1', underline='single')
    lines = [
        'How to use this workbook',
        '1. Each sheet matches a lesson: L07 is lesson 7, L08b is the second example of lesson 8, and so on.',
        '2. The example data from the lesson is already typed in, in the same cells as on the lesson page.',
        '3. Blue cells with a dashed edge are for you: write the formula the lesson explains there.',
        '    Point at a blue cell to see the result the lesson gets, so you can check your answer.',
        '4. Yellow cells are inputs, as on the lesson pages: change them and watch your formulas update.',
        '5. Some lessons (like 18, 25 and 30) need no sheet: follow the steps in the lesson itself.',
        '6. Lesson 25 uses a separate file, messy-bom.csv, which you can download from that lesson.',
        'Tip: save your own copy (File > Save As) before you start, so you can always go back to the original.',
    ]
    r = 4
    for i, line in enumerate(lines):
        c = ws.cell(row=r, column=1, value=line)
        if i == 0:
            c.font = Font(name='Calibri', bold=True, size=13)
        r += 1
    r += 1
    ws.cell(row=r, column=1, value='Sheet').font = Font(name='Calibri', bold=True)
    ws.cell(row=r, column=2, value='Lesson').font = Font(name='Calibri', bold=True)
    for c in (1, 2):
        ws.cell(row=r, column=c).fill = HEAD
    r += 1
    for name in names:
        n = int(name[1:3])
        les = lessons_list[n - 1]
        a = ws.cell(row=r, column=1, value=name)
        a.hyperlink = "#'%s'!A1" % name
        a.font = Font(name='Calibri', color='1F4FD1', underline='single')
        b = ws.cell(row=r, column=2, value='Lesson %d: %s' % (n, les['title']))
        b.hyperlink = SITE + les['slug'] + '.html'
        r += 1
    for row in ws.iter_rows(min_row=4, max_row=r):
        for c in row:
            c.alignment = Alignment(vertical='top', wrap_text=False)


def main():
    out = os.path.join(ROOT, 'excel', 'files', 'excel-course-practice.xlsx')
    os.makedirs(os.path.dirname(out), exist_ok=True)
    les = lessons()
    wb, placed = place(les, 'practice')
    wb.properties.title = 'Learn Excel from zero: practice workbook'
    wb.properties.creator = 'Nexus CAD Studio'
    wb.save(out)
    print('wrote %s (%d sheets)' % (os.path.relpath(out, ROOT), len(wb.sheetnames)))


if __name__ == '__main__':
    sys.exit(main())
