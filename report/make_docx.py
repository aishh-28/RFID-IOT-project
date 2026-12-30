#!/usr/bin/env python3
"""Build report.docx from report.tex.      Usage:  python3 make_docx.py

report.tex stays the only file you edit. This script makes a temporary,
Word-friendly copy of it, converts that with pandoc, and then adds the page
border, header/footer and table styling. Needs: latexmk, pdftoppm, pandoc.
"""
import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
TMP = Path(tempfile.mkdtemp(prefix="docx-"))


def run(*cmd, cwd=HERE):
    r = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True)
    if r.returncode:
        raise SystemExit(f"{cmd[0]} failed:\n{(r.stdout + r.stderr)[-3000:]}")


def group(t, i):
    """t[i] is '{': return the index just after the matching '}'."""
    depth = 0
    for j in range(i, len(t)):
        if t[j] == "{" and t[j - 1] != "\\":
            depth += 1
        elif t[j] == "}" and t[j - 1] != "\\":
            depth -= 1
            if depth == 0:
                return j + 1
    raise ValueError("unbalanced braces")


def command_args(t, name, n):
    """Yield (start, end, args) for every \\name{..}x n in t."""
    for m in re.finditer(r"\\%s(?![A-Za-z])" % name, t):
        i, args = m.end(), []
        for _ in range(n):
            while i < len(t) and t[i] != "{":
                i += 1
            j = group(t, i)
            args.append(t[i + 1:j - 1])
            i = j
        yield m.start(), i, args


def replace_command(t, name, n, fn):
    for start, end, args in reversed(list(command_args(t, name, n))):
        t = t[:start] + fn(*args) + t[end:]
    return t


# ---------------------------------------------------------------- 1. LaTeX run
print("Compiling the PDF (for numbers, references and contents)...")
run("latexmk", "-pdf", "-interaction=nonstopmode", "-halt-on-error", "report.tex")
src = (HERE / "report.tex").read_text()
preamble, body = src.split(r"\begin{document}", 1)
body = body.split(r"\end{document}")[0]
body = re.sub(r"(?<!\\)%.*\n", lambda m: "\n" if "lstlisting" not in m.group(0) else m.group(0), body)

# ---------------------------------------------------------------- 2. diagrams -> PNG
print("Drawing the diagrams...")
tikz_setup = preamble[preamble.index(r"\usepackage{tikz}"):].split("\n")[:2]
styles_at = preamble.index(r"\tikzset{")
styles = preamble[styles_at:group(preamble, preamble.index("{", styles_at))]
colours = "\n".join(re.findall(r"\\definecolor.*", preamble))
pictures = re.findall(r"\\begin\{tikzpicture\}.*?\\end\{tikzpicture\}", body, re.S)
for k, pic in enumerate(pictures):
    (TMP / f"fig{k}.tex").write_text(
        "\\documentclass[border=4pt]{standalone}\n\\usepackage{mathptmx,xcolor}\n"
        + "\n".join(tikz_setup) + "\n" + colours + "\n" + styles
        + "\n\\begin{document}\n" + pic + "\n\\end{document}\n")
    run("pdflatex", "-interaction=nonstopmode", "-halt-on-error", f"fig{k}.tex", cwd=TMP)
    run("pdftoppm", "-r", "220", "-png", "-singlefile", f"fig{k}.pdf", f"fig{k}", cwd=TMP)

counter = iter(range(len(pictures)))


def picture_to_image(_):
    k = next(counter)
    w = int.from_bytes((TMP / f"fig{k}.png").read_bytes()[16:20], "big") / 220
    return "\\includegraphics[width=%.2fin]{%s}" % (min(w, 6.0), TMP / f"fig{k}.png")


body = re.sub(r"\\resizebox\{\\textwidth\}\{!\}\{%?\s*(\\begin\{tikzpicture\}.*?\\end\{tikzpicture\})\}",
              r"\1", body, flags=re.S)
body = re.sub(r"\\begin\{tikzpicture\}.*?\\end\{tikzpicture\}", picture_to_image, body, flags=re.S)

# ---------------------------------------------------------------- 3. numbers
aux = (HERE / "report.aux").read_text()
labels = {m.group(1): m.group(2) for m in re.finditer(r"\\newlabel\{([^}]+)\}\{\{([^{}]*)\}", aux)}


def entries(ext):
    out = []
    for _, _, (kind, text, page) in command_args((HERE / f"report.{ext}").read_text(), "contentsline", 3):
        num = ""
        m = re.match(r"\\numberline\s*", text)
        if m:
            j = group(text, m.end())
            num, text = text[m.end() + 1:j - 1], text[j:]
        out.append((kind, num, text.replace(r"\relax", "").strip(), page))
    return out


def list_table(rows, heads):
    out = "\\begin{tabular}{lll}\n" + " & ".join("\\textbf{%s}" % h for h in heads) + "\\\\\n"
    return out + "".join(" & ".join(r) + "\\\\\n" for r in rows) + "\\end{tabular}\n"


def toc_rows():
    rows, appendix = [], False
    for kind, num, text, page in entries("toc"):
        if kind == "chapter":
            appendix = appendix or num == "A"
            title = text.upper() if "\\" not in text else text
            if appendix and num:
                num, title = "", f"APPENDIX {num}: {title}"
            rows.append(["\\textbf{%s}" % x if x else "" for x in (num, title, page)])
        elif kind == "section":
            rows.append([num, text, page])
    return rows


lof, lot = entries("lof"), entries("lot")
body = body.replace(r"\gatherlist{toc}", "").replace(r"\gatherlist{lof}", "").replace(r"\gatherlist{lot}", "")
for heads, rows in ((("Chapter / Section", "Title", "Page No."), toc_rows()),
                    (("Fig. No.", "Caption", "Page No."), [[n, t, p] for _, n, t, p in lof]),
                    (("Table No.", "Caption", "Page No."), [[n, t, p] for _, n, t, p in lot])):
    body = re.sub(r"\\listtable(\{[^{}]*\}){4}", lambda _: list_table(rows, heads), body, count=1)

body = replace_command(body, "ref", 1, lambda k: labels.get(k, "??"))
keys = re.findall(r"\\bibitem\{([^}]+)\}", body)
body = replace_command(body, "cite", 1,
                       lambda k: "[%s]" % ", ".join(str(keys.index(x.strip()) + 1) for x in k.split(",")))
body = body.replace("~[", " [")


def bibliography(m):
    items = re.split(r"\\bibitem\{[^}]+\}", m.group(1))[1:]
    return "\\chapter*{References}\n" + "".join(f"[{n}] {t.strip()}\n\n" for n, t in enumerate(items, 1))


body = re.sub(r"\\begin\{thebibliography\}\{\d+\}(.*?)\\end\{thebibliography\}", bibliography, body, flags=re.S)

# figure / table captions get "Fig. 1.1" / "Table 2.1" in front
for env, prefix, numbers in (("figure", "Fig.", lof), ("table", "Table", lot)):
    queue = iter([n for _, n, _, _ in numbers])
    pattern = r"\\shot(?![A-Za-z])|\\begin\{(?:%s)\}" % ("figure" if env == "figure" else "table|longtable")
    parts, last = [], 0
    if env == "figure":
        # expand \shot{file}{caption}{label} first
        body = replace_command(body, "shot", 3, lambda f, c, l: "\\begin{figure}" + (
            "\\includegraphics[width=6in]{%s}" % (HERE / f) if (HERE / f).exists()
            else "[Insert screenshot: %s]" % f.replace("_", "\\_")) + "\\caption{%s}\\end{figure}" % c)
    scope = r"\\begin\{%s\}.*?\\end\{%s\}"
    names = ["figure"] if env == "figure" else ["table", "longtable"]
    regex = "|".join(scope % (n, n) for n in names)

    def number(m, queue=queue, prefix=prefix):
        chunk = m.group(0)
        if "\\caption" not in chunk:
            return chunk
        i = chunk.index("\\caption{") + len("\\caption{")
        return chunk[:i] + f"{prefix} {next(queue)} " + chunk[i:]

    body = re.sub(regex, number, body, flags=re.S)

# ---------------------------------------------------------------- 4. code listings
listing_no = {}
chapter = 0


def listing(opts, code):
    lang = re.search(r"language=([^,\]]*)", opts)
    cap = re.search(r"caption=\{((?:[^{}]|\{[^{}]*\})*)\}", opts)
    text = "\\begin{verbatim}\n" + code.strip("\n") + "\n\\end{verbatim}\n"
    if cap:
        text += "\\begin{Caption}Listing: %s\\end{Caption}\n" % cap.group(1)
    return text


def input_listing(m):
    opts, path = m.group(1), m.group(2)
    lines = (HERE / path).read_text().split("\n")
    first = re.search(r"firstline=(\d+)", opts)
    last = re.search(r"lastline=(\d+)", opts)
    return listing(opts, "\n".join(lines[int(first.group(1)) - 1 if first else 0:
                                          int(last.group(1)) if last else None]))


body = re.sub(r"\\lstinputlisting\[((?:[^\[\]{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\]\{([^}]+)\}", input_listing, body)
body = re.sub(r"\\begin\{lstlisting\}\[((?:[^\[\]{}]|\{(?:[^{}]|\{\})*\})*)\](.*?)\\end\{lstlisting\}",
              lambda m: listing(m.group(1), m.group(2)), body, flags=re.S)

# ---------------------------------------------------------------- 5. front pages and layout commands


def centred(env, text):
    return "\\begin{%s}%s\\end{%s}\n\n" % (env, text.strip(), env)


def cover(m):
    t = m.group(1)
    t = re.sub(r"\\vfill|\\vspace\*?\{[^}]*\}|\\centering|\\thispagestyle\{empty\}|\\setstretch\{[^}]*\}|\\setlength\{\\parskip\}\{0pt\}", "", t)
    out = []
    for block in re.split(r"\\par(?![a-z])", t):
        block = block.strip().strip("{}") if "\\logo" not in block else block.strip()
        block = block.lstrip("}{ \n")
        if not block:
            continue
        size = re.match(r"\\fontsize\{(\d+)\}\{\d+\}\\selectfont", block)
        if size:
            block = block[size.end():]
        bold = "\\bfseries" in block
        block = block.replace("\\bfseries", "").strip()
        env = {"16": "CoverBig", "14": "CoverMid"}.get(size and size.group(1), "Centered")
        for line in re.split(r"\\\\", block):
            line = line.strip()
            if line.startswith("\\logo"):
                out.append(centred("Centered", line))
            elif line:
                out.append(centred(env, "\\textbf{%s}" % line if bold else line))
    return "".join(out)


body = re.sub(r"\\begin\{titlepage\}(.*?)\\end\{titlepage\}", cover, body, flags=re.S)

# certificate heading block: one centred paragraph per line
body = re.sub(r"\\begin\{center\}\s*\\setstretch\{1\.15\}(.*?)\\end\{center\}",
              lambda m: "".join(centred("Centered", re.sub(r"\\fontsize\{\d+\}\{\d+\}\\selectfont|\\footnotesize|^\{|\}$", "", x.strip())
                                        .replace("\\bfseries", "").join(["\\textbf{", "}"]) if "\\logo" not in x else x.strip())
                                for x in re.split(r"\\\\(?:\[[^\]]*\])?", m.group(1)) if x.strip()),
              body, flags=re.S)
body = body.replace(r"\begin{center}\bfseries EXTERNAL VIVA-VOCE\end{center}",
                    centred("Centered", r"\textbf{EXTERNAL VIVA-VOCE}"))


def signature_block(m):
    text = re.sub(r"\\vspace\{[^}]*\}|\\noindent|\\par(?![a-z])", "\n", m.group(0))
    text = re.sub(r"\\makebox\[[^\]]*\]\[\w\]", "", text)
    text = re.sub(r"\\hfill\s*", " & ", text)
    rows = [x.strip() if "&" in x else x.strip() + " &" for x in text.split("\n") if x.strip()]
    return "\\begin{tabular}{lr}\n" + "".join(r + "\\\\\n" for r in rows) + "\\end{tabular}\n\n"


body = re.sub(r"\\noindent\\textbf\{Signature of the Student\}.*?(?=\\fronthead)", signature_block, body, flags=re.S)
body = re.sub(r"\\begin\{flushright\}(.*?)\\end\{flushright\}",
              lambda m: "".join(centred("RightText", x) for x in
                                re.sub(r"\\setstretch\{[^}]*\}", "", m.group(1)).split("\\\\")), body, flags=re.S)

# acknowledgement: indented, widely spaced paragraphs
body = re.sub(r"(\\fronthead\{Acknowledgement\})\s*\{(.*?)\\par\}",
              lambda m: m.group(1) + "\n" + "".join(centred("Ack", p) for p in m.group(2).split("\n\n")
                                                    if p.strip() and "setstretch" not in p), body, flags=re.S)

# certificate: side-by-side minipages become a borderless table, centred lines become paragraphs
def tex_lines(x):
    x = re.sub(r"\\ragged(right|left)", "", x)
    return [p.strip() for p in re.split(r"\\\\(?:\[[^\]]*\])?", x) if p.strip()]


def side_by_side(m):
    a, b = tex_lines(m.group(1)), tex_lines(m.group(2))
    n = max(len(a), len(b))
    a, b = a + [""] * (n - len(a)), b + [""] * (n - len(b))
    return "\\begin{tabular}{ll}\n" + "".join(f"{x} & {y}\\\\\n" for x, y in zip(a, b)) + "\\end{tabular}\n\n"


mini = r"\\begin\{minipage\}\[t\]\{[^}]*\}(.*?)\\end\{minipage\}"
body = re.sub(mini + r"\s*\\hfill\s*" + mini, side_by_side, body, flags=re.S)
body = re.sub(r"\\begin\{center\}(\s*\\textbf\{Signature of the Principal\}.*?)\\end\{center\}",
              lambda m: "".join(centred("Centered", x) for x in tex_lines(m.group(1))), body, flags=re.S)

# functional requirements keep their FR1, FR2 ... labels
body = re.sub(r"\\begin\{enumerate\}\[[^\]]*label=FR[^\]]*\](.*?)\\end\{enumerate\}",
              lambda m: "".join(f"FR{n}. {x.strip()}\n\n" for n, x in enumerate(m.group(1).split("\\item")[1:], 1)),
              body, flags=re.S)


def marker(name):
    return f"\n\n@@{name}@@\n\n"


body = replace_command(body, "fronthead", 1, lambda t: marker("BREAK") + centred("FrontHead", t.upper()))
body = replace_command(body, "underhead", 1, lambda t: centred("FrontHead", t.upper()))
body = replace_command(body, "tocmark", 1, lambda t: marker("BREAK"))
body = replace_command(body, "logo", 3, lambda f, h, _: "\\includegraphics[height=%s]{%s}" % (h, HERE / f))
body = body.replace(r"\bordersfalse", marker("BODY"))
body = body.replace("\\appendix\n", marker("APPENDIX"))
body = re.sub(r"\\makebox\[[^\]]*\]\{\\dotfill\}|\\dotfill", "..............................", body)
body = re.sub(r"\\hspace\{[^}]*\}", " ", body)
body = re.sub(r"\\addtocontents\{toc\}\{[^\n]*\}", "", body)
body = re.sub(r"\\(pagenumbering|usestyle|thispagestyle)\{[^}]*\}|\\setlength\{\\footskip\}\{[^}]*\}|"
              r"\\(clearpage|newpage|phantomsection|smallskip|medskip|noindent|frenchspacing)(?![A-Za-z])|"
              r"\\vspace\{[^}]*\}|\\addcontentsline\{[^}]*\}\{[^}]*\}\{[^}]*\}|\\setstretch\{[^}]*\}", "", body)

# ---------------------------------------------------------------- 6. tables pandoc can read
body = re.sub(r"\\endfirsthead.*?\\endfoot", "", body, flags=re.S)


def simple_tables(t):
    for env in ("tabularx", "tabular", "longtable"):
        for m in reversed(list(re.finditer(r"\\begin\{%s\}" % env, t))):
            i = m.end()
            if env == "tabularx":
                i = group(t, i)
            j = group(t, i)
            end = t.index("\\end{%s}" % env, j)
            inner = re.sub(r"\\hline|\\rowcolor\{\w+\}|\\endhead|\\tabularnewline", "", t[j:end])
            inner = re.sub(r"\\label\{[^}]*\}", "", inner)
            cap = ""
            found = list(command_args(inner, "caption", 1))
            if found:
                a, b, (cap,) = found[0]
                inner = inner[:a] + inner[b:].lstrip().removeprefix("\\\\")
                cap = "\\caption{%s}\\\\\n" % cap
            first_row = inner.strip().split("\\\\")[0]
            cols = len(re.findall(r"(?<!\\)&", first_row)) + 1
            kind = "longtable" if cap else "tabular"
            t = t[:m.start()] + "\\begin{%s}{%s}\n%s%s\\end{%s}" % (kind, "l" * cols, cap, inner.strip() + "\n", kind) \
                + t[end + len("\\end{%s}" % env):]
    return t




def caption_into_table(m):
    """pandoc only keeps a table title that is inside the table itself."""
    chunk = m.group(0)
    found = list(command_args(chunk, "caption", 1))
    start = re.search(r"\\begin\{(tabularx|tabular)\}", chunk)
    if not found or not start:
        return chunk
    a, b, (cap,) = found[0]
    chunk = chunk[:a] + chunk[b:]
    start = re.search(r"\\begin\{(tabularx|tabular)\}", chunk)
    i = group(chunk, start.end()) if start.group(1) == "tabularx" else start.end()
    j = group(chunk, i)
    return chunk[:j] + "\n\\caption{%s}\\\\\n" % cap + chunk[j:]


body = re.sub(r"\\begin\{table\}.*?\\end\{table\}", caption_into_table, body, flags=re.S)
# "label text\\ next label" becomes separate paragraphs (Word stretches forced line breaks)
body = re.sub(r"(?m)^([^&\n]*)\\\\[ \t]*\n(?=\\textbf\{)", "\\1\n\n", body)
# degree signs as plain text (Word shows the maths version as an empty box)
body = body.replace(r"$^\circ$", "\u00b0").replace(r"^\circ$", "$\u00b0")
body = simple_tables(body)
# a caption written above the tabular (table float) stays with its table
body = re.sub(r"\\begin\{table\}(?:\[\w*\])?|\\end\{table\}|\\centering|\\small(?![A-Za-z])|\\footnotesize|"
              r"\\renewcommand\{\\arraystretch\}\{[^}]*\}|\\setlength\{\\(tabcolsep|LTpre)\}\{[^}]*\}|\\label\{[^}]*\}",
              lambda m: "" if m.group(0) != "\\end{table}" else "", body)

macros = "\n".join(re.findall(r"\\newcommand\{\\(?:proj|projcaps)\}.*", preamble))
(TMP / "word.tex").write_text("\\documentclass{report}\n" + macros + "\n\\begin{document}\n" + body + "\n\\end{document}\n")

# ---------------------------------------------------------------- 7. pandoc
FILTER = r'''
local chapter, section, sub, appendix = 0, 0, 0, false
local function raw(x) return pandoc.RawBlock('openxml', x) end
local styles = {Ack='Acknowledgement Text', Centered='Centered', CoverBig='Cover Big', CoverMid='Cover Mid',
                FrontHead='Front Head', RightText='Right Text', Caption='Caption'}
local function walk(blocks)
  local out = pandoc.List()
  for _, b in ipairs(blocks) do
    local text = pandoc.utils.stringify(b)
    if b.t == 'Para' and text == '@@BREAK@@' then
      out:insert(raw('<w:p><w:r><w:br w:type="page"/></w:r></w:p>'))
    elseif b.t == 'Para' and text == '@@BODY@@' then
      out:insert(raw('<!--BODY-->'))
    elseif b.t == 'Para' and text == '@@APPENDIX@@' then
      appendix, chapter = true, 0
    elseif b.t == 'Header' then
      local numbered = not b.classes:includes('unnumbered')
      local c = b.content
      if b.level == 1 then
        local title = pandoc.walk_inline(pandoc.Span(c), {Str=function(s) return pandoc.Str(pandoc.text.upper(s.text)) end}).content
        if numbered then
          chapter, section = chapter + 1, 0
          local n = appendix and string.char(64 + chapter) or tostring(chapter)
          local head = pandoc.List({pandoc.Str((appendix and 'APPENDIX ' or 'CHAPTER ') .. n), pandoc.LineBreak()})
          head:extend(title)
          b.content = head
        else b.content = title end
      elseif numbered then
        local n = appendix and string.char(64 + chapter) or tostring(chapter)
        if b.level == 2 then section, sub = section + 1, 0; n = n .. '.' .. section
        elseif b.level == 3 then sub = sub + 1; n = n .. '.' .. section .. '.' .. sub end
        if b.level <= 3 then local h = pandoc.List({pandoc.Str(n), pandoc.Space()}); h:extend(c); b.content = h end
      end
      out:insert(b)
    elseif b.t == 'Div' and styles[b.classes[1]] then
      out:insert(pandoc.Div(b.content, pandoc.Attr('', {}, {['custom-style']=styles[b.classes[1]]})))
    elseif b.t == 'Div' then
      out:extend(walk(b.content))
    else out:insert(b) end
  end
  return out
end
function Pandoc(d) d.blocks = walk(d.blocks); return d end
'''
(TMP / "filter.lua").write_text(FILTER)
print("Converting with pandoc...")
run("pandoc", "-f", "latex", "-t", "docx", "--lua-filter", "filter.lua", "-o", "raw.docx", "word.tex", cwd=TMP)

# ---------------------------------------------------------------- 8. Word styling
W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
title = re.search(r"\\newcommand\{\\proj\}\{(.*)\}", preamble).group(1).replace("&", "&amp;")
FONT = '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman" w:eastAsia="Times New Roman"/>'


def style(sid, name, size, bold=False, align="both", before=0, after=120, line=300, font=FONT, extra=""):
    return (f'<w:style w:type="paragraph" w:styleId="{sid}"><w:name w:val="{name}"/>'
            f'<w:basedOn w:val="Normal"/><w:qFormat/><w:pPr>{extra}<w:spacing w:before="{before}" w:after="{after}" '
            f'w:line="{line}" w:lineRule="auto"/><w:jc w:val="{align}"/></w:pPr><w:rPr>{font}'
            f'<w:b w:val="{int(bold)}"/><w:i w:val="0"/><w:color w:val="000000"/><w:sz w:val="{size * 2}"/>'
            f'<w:szCs w:val="{size * 2}"/></w:rPr></w:style>')


mono = FONT  # code is in Times New Roman too
new_styles = {
    "Normal": style("Normal", "Normal", 12).replace('<w:basedOn w:val="Normal"/>', ""),
    "BodyText": style("BodyText", "Body Text", 12),
    "FirstParagraph": style("FirstParagraph", "First Paragraph", 12),
    "Compact": style("Compact", "Compact", 12, align="left", after=20, line=240),
    "Heading1": style("Heading1", "heading 1", 14, True, "center", 240, 240, 240, extra='<w:keepNext/><w:outlineLvl w:val="0"/>'),
    "Heading2": style("Heading2", "heading 2", 14, True, "left", 200, 120, extra='<w:keepNext/><w:outlineLvl w:val="1"/>'),
    "Heading3": style("Heading3", "heading 3", 14, True, "left", 160, 100, extra='<w:keepNext/><w:outlineLvl w:val="2"/>'),
    "Centered": style("Centered", "Centered", 12, align="center", after=40, line=252),
    "CoverBig": style("CoverBig", "Cover Big", 14, align="center", after=120, line=240),
    "CoverMid": style("CoverMid", "Cover Mid", 14, align="center", after=120, line=240),
    "FrontHead": style("FrontHead", "Front Head", 14, True, "center", 0, 200, 240),
    "RightText": style("RightText", "Right Text", 12, True, "right", after=0, line=240),
    "Caption": style("Caption", "caption", 12, True, "center", 120, 80, 240),
    "TableCaption": style("TableCaption", "Table Caption", 12, True, "center", 120, 80, 240, extra="<w:keepNext/>"),
    "ImageCaption": style("ImageCaption", "Image Caption", 12, True, "center", 80, 160, 240),
    "CaptionedFigure": style("CaptionedFigure", "Captioned Figure", 12, align="center", extra="<w:keepNext/>"),
    "Figure": style("Figure", "Figure", 12, align="center"),
    "SourceCode": style("SourceCode", "Source Code", 12, align="left", after=0, line=240),
}


new_styles["AcknowledgementText"] = style("AcknowledgementText", "Acknowledgement Text", 12, align="left", after=300, line=360,
                                          ).replace("<w:spacing", '<w:spacing')
new_styles["Heading4"] = style("Heading4", "heading 4", 14, True, "left", 120, 60, extra='<w:keepNext/><w:outlineLvl w:val="3"/>')
new_styles["Heading5"] = style("Heading5", "heading 5", 12, True, "left", 120, 60, extra="<w:keepNext/><w:outlineLvl w:val=\"4\"/>")
new_styles["VerbatimChar"] = (f'<w:style w:type="character" w:styleId="VerbatimChar"><w:name w:val="Verbatim Char"/>'
                              f'<w:rPr>{mono}<w:sz w:val="24"/></w:rPr></w:style>')


def fix_styles(x):
    for sid, xml in new_styles.items():
        pat = r'<w:style [^>]*w:styleId="%s"[^>]*?(?:/>|>.*?</w:style>)' % sid
        x, n = re.subn(pat, lambda _: xml, x, count=1, flags=re.S)
        if not n:
            x = x.replace("</w:styles>", xml + "</w:styles>")
    return x


def borders(tag, val="single", sz=4):
    return f"<w:{tag}>" + "".join(f'<w:{s} w:val="{val}" w:sz="{sz}" w:space="0" w:color="000000"/>'
                                  for s in ("top", "left", "bottom", "right", "insideH", "insideV")) + f"</w:{tag}>"


FULL = 8300  # text width in twentieths of a point
WIDTHS = {("Chapter / Section", "Title"): [1300, 5850, 1150], ("Fig. No.", "Caption"): [1300, 5850, 1150],
          ("Table No.", "Caption"): [1300, 5850, 1150], ("ABBREVIATION", "FULL FORM / MEANING"): [2300, 6000]}


def fix_table(tbl, plain):
    rows = re.findall(r"<w:tr[ >].*?</w:tr>", tbl, re.S)
    head = tuple("".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", c)) for c in re.findall(r"<w:tc>.*?</w:tc>", rows[0], re.S))
    n = len(head)
    widths = WIDTHS.get(head[:2])
    if not widths:
        texts = [["".join(re.findall(r"<w:t[^>]*>([^<]*)</w:t>", c)) for c in re.findall(r"<w:tc>.*?</w:tc>", r, re.S)]
                 for r in rows]
        weight = [max(8, min(45, max((len(r[k]) for r in texts if k < len(r)), default=8))) for k in range(n)]
        widths = [FULL * w // sum(weight) for w in weight]
    tbl = re.sub(r"<w:tblPr>.*?</w:tblPr>", lambda _: (
        '<w:tblPr><w:tblW w:w="%d" w:type="dxa"/><w:jc w:val="center"/>' % FULL
        + borders("tblBorders", "nil" if plain else "single")
        + '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100" w:type="dxa"/>'
          '<w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>'), tbl, count=1, flags=re.S)
    tbl = re.sub(r"<w:tblGrid>.*?</w:tblGrid>|<w:tblGrid\s*/>", lambda _: "<w:tblGrid>" + "".join(
        f'<w:gridCol w:w="{w}"/>' for w in widths) + "</w:tblGrid>", tbl, count=1, flags=re.S)
    for i, row in enumerate(rows):
        new = re.sub(r"<w:tcPr\s*/>|<w:tcPr>.*?</w:tcPr>", "", row, flags=re.S)
        shade = '<w:shd w:val="clear" w:color="auto" w:fill="D9E2F3"/>' if i == 0 and not plain else ""
        col = iter(widths)
        new = new.replace("<w:tc>", "\0").split("\0")
        new = new[0] + "".join(f'<w:tc><w:tcPr><w:tcW w:w="{next(col)}" w:type="dxa"/>{shade}</w:tcPr>' + c for c in new[1:])
        new = re.sub(r"<w:trPr>.*?</w:trPr>|<w:trPr\s*/>", "", new, flags=re.S)
        if i == 0 and not plain:
            new = re.sub(r"(<w:tr(?: [^>]*)?>)", r"\1<w:trPr><w:tblHeader/></w:trPr>", new, count=1)
        tbl = tbl.replace(row, new, 1)
    return tbl


def edge(side, sz):
    return f'<w:{side} w:val="single" w:sz="{sz}" w:space="4" w:color="8B0000"/>'


def part(tag, content):
    return f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:{tag} xmlns:w="{W}" xmlns:r="{R}">{content}</w:{tag}>'


def page_field():
    return ('<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'
            '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>')


def text_run(t, bold=False):
    b = "<w:b/>" if bold else ""
    return f'<w:r><w:rPr>{b}<w:sz w:val="24"/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>'


parts = {
    "hdrBody": part("hdr", f'<w:p><w:pPr><w:pBdr>{edge("bottom", 18)}</w:pBdr><w:spacing w:after="0"/><w:jc w:val="center"/></w:pPr>{text_run(title, True)}</w:p>'),
    "ftrBody": part("ftr", f'<w:p><w:pPr><w:pBdr>{edge("top", 18)}</w:pBdr><w:tabs><w:tab w:val="center" w:pos="4150"/><w:tab w:val="right" w:pos="8300"/></w:tabs>'
                           f'<w:spacing w:after="0"/><w:jc w:val="left"/></w:pPr>{text_run("2026-27")}<w:r><w:tab/></w:r>{text_run("Dept of BCA")}<w:r><w:tab/></w:r>{page_field()}</w:p>'),
    "ftrFront": part("ftr", f'<w:p><w:pPr><w:spacing w:after="0"/><w:jc w:val="right"/></w:pPr>{page_field()}</w:p>'),
    "ftrCover": part("ftr", "<w:p/>"),
}
PAGE = ('<w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" '
        'w:header="567" w:footer="%d" w:gutter="0"/>')
frame = "".join(f'<w:{s} w:val="double" w:sz="24" w:space="24" w:color="000000"/>' for s in ("top", "left", "bottom", "right"))
front_sect = ('<w:sectPr><w:footerReference w:type="default" r:id="ftrFront"/><w:footerReference w:type="first" r:id="ftrCover"/>'
              + PAGE % 700 + f'<w:pgBorders w:offsetFrom="page">{frame}</w:pgBorders>'
              '<w:pgNumType w:fmt="lowerRoman" w:start="0"/><w:titlePg/></w:sectPr>')
body_sect = ('<w:sectPr><w:headerReference w:type="default" r:id="hdrBody"/><w:footerReference w:type="default" r:id="ftrBody"/>'
             + PAGE % 567 + '<w:pgNumType w:fmt="decimal" w:start="1"/></w:sectPr>')


def fix_document(x):
    x = re.sub(r"<w:tbl>.*?</w:tbl>",
               lambda m: fix_table(m.group(0), "Signature" in m.group(0).split("</w:tr>")[0]), x, flags=re.S)
    x = x.replace("<!--BODY-->", f"<w:p><w:pPr>{front_sect}</w:pPr></w:p>")
    x = re.sub(r"<w:sectPr\s*/>(?=\s*</w:body>)|<w:sectPr(?:(?!<w:sectPr).)*?</w:sectPr>(?=\s*</w:body>)", "", x, flags=re.S)
    x = x.replace("</w:body>", body_sect + "</w:body>")
    if "xmlns:r=" not in x[:2000]:
        x = x.replace("<w:document ", f'<w:document xmlns:r="{R}" ', 1)
    return x


out = HERE / "report.docx"
with zipfile.ZipFile(TMP / "raw.docx") as zin, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
    for item in zin.namelist():
        data = zin.read(item)
        if item == "word/document.xml":
            data = fix_document(data.decode()).encode()
        elif item == "word/styles.xml":
            data = fix_styles(data.decode()).encode()
        elif item == "word/_rels/document.xml.rels":
            rels = "".join(f'<Relationship Id="{n}" Type="{R}/{"header" if n.startswith("hdr") else "footer"}" Target="{n}.xml"/>'
                           for n in parts)
            data = data.decode().replace("</Relationships>", rels + "</Relationships>").encode()
        elif item == "[Content_Types].xml":
            kinds = "".join(f'<Override PartName="/word/{n}.xml" ContentType="application/vnd.openxmlformats-officedocument.'
                            f'wordprocessingml.{"header" if n.startswith("hdr") else "footer"}+xml"/>' for n in parts)
            data = data.decode().replace("</Types>", kinds + "</Types>").encode()
        zout.writestr(item, data)
    for n, xml in parts.items():
        zout.writestr(f"word/{n}.xml", xml)
shutil.rmtree(TMP)
print(f"Done: {out}")
