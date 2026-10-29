#!/usr/bin/env python3
"""Generate frontend/css/glass-sweep.css from frontend/css/app.css.

The PiMedia shells paint opaque dark surfaces with literal colours. The liquid
glass look needs those surfaces translucent so the scenic backdrop shows
through. Rather than hand-editing thousands of rules, this script finds every
dark, opaque colour in background/border declarations (and in surface-like
custom properties) and re-emits the same selector, inside the same @media
block, prefixed with `:where(html.gs-glass:not([data-theme="light"]))`, with the colour
swapped for a translucent glass tint. Readers and players keep their colours.

It also applies a type floor: legacy shells set labels at 7-10px, which is
unreadable over glass on phones and tablets, so every px font size under 11px
is re-emitted larger (see TYPE_FLOOR).

Run after editing app.css:  python3 tools/build_glass_sweep.py
"""
import re, sys, pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
SRC = ROOT / 'frontend/css/app.css'
OUT = ROOT / 'frontend/css/glass-sweep.css'
# :where() keeps each swept rule at its original specificity, so state rules
# in app.css (.active, :hover, .is-on) still win over the swept base rule.
PREFIX = ':where(html.gs-glass:not([data-theme="light"]))'

SKIP_SEL = re.compile(r'data-theme="?light|reader|Reader|player|Player|video|Video|lightbox|Lightbox|'
                      r'loginScreen|loginBox|pageViewer|Viewer|spread|Spread|scrim|Scrim|backdrop|Backdrop|'
                      r'@|::selection|::-webkit-scrollbar|progress|Progress|meter|Meter', re.I)
COLOR_PROPS = {'background', 'background-color', 'background-image', 'border', 'border-color',
               'border-top', 'border-bottom', 'border-left', 'border-right', 'border-top-color',
               'border-bottom-color', 'border-left-color', 'border-right-color', 'outline-color'}
VAR_SURFACE = re.compile(r'^--[a-z0-9-]*(bg|panel|surface|card|raised|deep|elev|soft|sheet|side|field|input|well|chip|tile|row|line|border|stroke|hair)[a-z0-9-]*$', re.I)
TYPE_PREFIX = ':where(html.gs-glass)'
FONT_PX = re.compile(r'(?<![\w.-])(\d+(?:\.\d+)?)px\b')
# Tiny counters (badge digits) get a smaller lift so they still fit their dot.
TYPE_FLOOR = [(7.5, 2.5), (8.5, 10.5), (9.5, 11), (10.25, 11.5), (11, 12)]


def floor_px(px):
    for limit, new in TYPE_FLOOR:
        if px <= limit:
            return px + new if limit == 7.5 else new
    return None


def font_px(prop, val):
    """The px font size a declaration sets, or None."""
    p = prop.strip().lower()
    if p == 'font-size':
        m = re.fullmatch(r'\s*(\d+(?:\.\d+)?)px\s*', val)
    elif p == 'font':
        m = re.search(r'(?:^|\s)(\d+(?:\.\d+)?)px(?=\s*(?:/|\s))', val)
    else:
        return None
    return float(m.group(1)) if m else None


def font_floor(prop, val):
    p = prop.strip().lower()
    if p == 'font-size':
        m = re.fullmatch(r'\s*(\d+(?:\.\d+)?)px\s*', val)
    elif p == 'font':
        # The size is the token before an optional /line-height and the family.
        m = re.search(r'(?:^|\s)(\d+(?:\.\d+)?)px(?=\s*(?:/|\s))', val)
    else:
        return None
    if not m:
        return None
    new = floor_px(float(m.group(1)))
    return f'{new:g}px' if new else None


COLOR_RE = re.compile(r'#[0-9a-fA-F]{3,8}\b|rgba?\([^)]*\)')


def parse_color(tok):
    t = tok.lower()
    if t.startswith('#'):
        h = t[1:]
        if len(h) in (3, 4):
            h = ''.join(c * 2 for c in h)
        if len(h) not in (6, 8):
            return None
        r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
        a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
        return r, g, b, a
    m = re.match(r'rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+%?))?\s*\)', t)
    if not m:
        return None
    r, g, b = (float(m.group(i)) for i in (1, 2, 3))
    a = m.group(4)
    a = 1.0 if a is None else (float(a[:-1]) / 100 if a.endswith('%') else float(a))
    return r, g, b, a


def lum(r, g, b):
    def ch(c):
        c /= 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def glass_for(tok, kind):
    c = parse_color(tok)
    if not c:
        return None
    r, g, b, a = c
    if a < 0.55:
        return None
    L = lum(r, g, b)
    sat = max(r, g, b) - min(r, g, b)
    if sat > 70:          # tinted accents (blue chips, green badges) stay as they are
        return None
    if kind == 'line':
        if L > 0.2:
            return None
        return 'var(--gs-line)'
    if L < 0.0045:
        return 'var(--gs-deep)'
    if L < 0.011:
        return 'var(--gs-fill)'
    if L < 0.022:
        return 'var(--gs-fill-2)'
    if L < 0.06:
        return 'var(--gs-fill-3)'
    return None


def convert_decl(prop, val):
    p = prop.strip().lower()
    if p.startswith('--'):
        if not VAR_SURFACE.match(p):
            return None
        kind = 'line' if re.search(r'line|border|stroke|hair', p) else 'fill'
    elif p in COLOR_PROPS:
        kind = 'line' if p.startswith('border') or p.startswith('outline') else 'fill'
        if 'url(' in val:
            return None
    else:
        return None
    changed = False

    def sub(m):
        nonlocal changed
        rep = glass_for(m.group(0), kind)
        if rep:
            changed = True
            return rep
        return m.group(0)

    new = COLOR_RE.sub(sub, val)
    return new if changed else None


def prefix_selector(sel):
    parts = [s.strip() for s in re.split(r',(?![^()]*\))', sel) if s.strip()]
    out = []
    for s in parts:
        if SKIP_SEL.search(s):
            continue
        if s.startswith(':root'):
            out.append(':root:where(.gs-glass:not([data-theme="light"]))' + s[5:])
        elif re.match(r'html\b', s):
            out.append('html:where(.gs-glass:not([data-theme="light"]))' + s[4:])
        else:
            out.append(PREFIX + ' ' + s)
    return ', '.join(out)


def split_parts(head):
    return [x.strip() for x in re.split(r',(?![^()]*\))', head) if x.strip()]


def tiny_selectors(css):
    """Selectors that set a px font size under the floor anywhere in app.css."""
    found = set()
    for head, body in re.findall(r'([^{}]+)\{([^{}]*)\}', css):
        for d in body.split(';'):
            if ':' in d:
                prop, val = d.split(':', 1)
                px = font_px(prop, val.replace('!important', ''))
                if px is not None and floor_px(px):
                    found.update(split_parts(head.strip()))
    return found


def main():
    css = re.sub(r'/\*.*?\*/', '', SRC.read_text(), flags=re.S)
    tiny = tiny_selectors(css)
    out, stack, buf, pos, n = [], [], '', 0, 0
    while pos < len(css):
        c = css[pos]
        if c == '{':
            head = buf.strip(); buf = ''
            if head.startswith('@media') or head.startswith('@supports'):
                stack.append(head); out.append(head + '{'); pos += 1; continue
            if head.startswith('@'):
                depth, pos = 1, pos + 1
                while depth:
                    depth += {'{': 1, '}': -1}.get(css[pos], 0); pos += 1
                continue
            end = css.index('}', pos); body = css[pos + 1:end]; pos = end + 1
            decls, type_decls = [], []
            for d in body.split(';'):
                if ':' not in d:
                    continue
                prop, val = d.split(':', 1)
                imp = '!important' in val
                val = val.replace('!important', '').strip()
                px = font_px(prop, val)
                if px is not None:
                    # Replay every size these selectors set, floored or not, so
                    # later app.css rules (breakpoints, states) keep their order.
                    size = font_floor(prop, val) or f'{px:g}px'
                    type_decls.append(f'font-size:{size}{" !important" if imp else ""}')
                new = convert_decl(prop, val)
                if new:
                    decls.append(f'{prop.strip()}:{new}{" !important" if imp else ""}')
            if decls:
                sel = prefix_selector(head)
                if sel:
                    out.append(f'{sel}{{{";".join(decls)}}}'); n += 1
            if type_decls and not re.search(r'data-theme="?light|::-webkit', head):
                parts = [x for x in split_parts(head) if x in tiny]
                sel = ', '.join(
                    ':root:where(.gs-glass)' + x[5:] if x.startswith(':root') else
                    'html:where(.gs-glass)' + x[4:] if re.match(r'html\b', x) else
                    TYPE_PREFIX + ' ' + x for x in parts)
                if parts:
                    out.append(f'{sel}{{{type_decls[-1]}}}'); n += 1
            continue
        if c == '}':
            if stack:
                stack.pop(); out.append('}')
            buf = ''; pos += 1; continue
        buf += c; pos += 1
    text = '\n'.join(out)
    # drop media blocks that ended up empty
    prev = None
    while prev != text:
        prev = text
        text = re.sub(r'@(media|supports)[^{]*\{\s*\}', '', text)
    OUT.write_text('/* Generated by tools/build_glass_sweep.py from app.css. Do not edit by hand. */\n'
                   + re.sub(r'\n{2,}', '\n', text).strip() + '\n')
    print(f'{n} rules -> {OUT.relative_to(ROOT)} ({OUT.stat().st_size // 1024} KB)')


if __name__ == '__main__':
    main()
