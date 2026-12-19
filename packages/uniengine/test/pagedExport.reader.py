"""Cross-read the paged fixture with Poppler and a fresh, headless LibreOffice profile."""
from pathlib import Path
import os
import re
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape
from zipfile import ZipFile

from docx import Document


def inspect_pdf(path):
    def read(*args):
        return subprocess.check_output([*args, str(path), '-'], timeout=30)

    pages = read('pdftotext', '-raw').decode().split('\f')
    text = re.sub(r'\s', '', ''.join(pages))
    assert '晶体测量报告四原子几何测量/合成数据问题A–B–C–D的有向二面角是多少？答案−45.00°' in text
    assert text.count('编号编号原子A原子B原子C原子D单位标记') >= 2
    assert 'ABCD' * 85 + '"#END_OF_SAMPLE' in text
    assert not re.search(r'private-|sample-table|SENTINEL|view3d', text)
    for i in range(80):
        row = str(i) + (f'R{i:03}' if i else '007') + 'ABCD°样本'
        assert row in text, row
        text = text.split(row, 1)[1]
    root = ET.fromstring(read('pdftotext', '-bbox'))
    boxes = root.findall('.//{*}page')
    assert len(boxes) >= 2
    for page in boxes:
        w, h = float(page.get('width')), float(page.get('height'))
        words = page.findall('.//{*}word')
        assert words
        for word in words:
            left, top, right, bottom = (float(word.get(key)) for key in ['xMin', 'yMin', 'xMax', 'yMax'])
            assert 0 < left <= right < w and 0 < top <= bottom < h, word.text
    fonts = subprocess.check_output(['pdffonts', str(path)], text=True).splitlines()[2:]
    assert fonts and all(line.split()[-5] == 'yes' for line in fonts)
    return len(boxes)


def inspect_word(path, root):
    with ZipFile(path) as archive:
        assert archive.testzip() is None
        assert 'word/media/image1.png' in archive.namelist()
        for member in archive.namelist():
            if not member.endswith('.png'):
                data = archive.read(member)
                assert not re.search(rb'private-|view3d|SENTINEL|TargetMode="External"|w:instrText|w:vanish', data)
    doc = Document(path)
    assert doc.paragraphs[0].text == '晶体测量报告'
    assert doc.tables[0].cell(1, 1).text == '007'
    doc.paragraphs[0].text += '（复核）'
    doc.tables[0].cell(1, 1).text = '008'
    doc.save(root / 'edited.docx')
    edited = Document(root / 'edited.docx')
    assert edited.paragraphs[0].text == '晶体测量报告（复核）'
    assert edited.tables[0].cell(1, 1).text == '008'
    assert len(edited.inline_shapes) == 1

    env = os.environ.copy()
    if sys.platform == 'darwin':
        # Headless Writer on macOS can miss the system CJK fonts when using a fresh profile.
        config = root / 'fonts.conf'
        config.write_text('<fontconfig><dir>/System/Library/Fonts</dir><dir>/Library/Fonts</dir>'
                          '<cachedir>' + escape(str(root / 'cache')) + '</cachedir>'
                          '<alias binding="strong"><family>Microsoft YaHei</family>'
                          '<prefer><family>Hiragino Sans GB</family></prefer></alias></fontconfig>')
        env['FONTCONFIG_FILE'] = str(config)
    subprocess.run(['soffice', '-env:UserInstallation=' + (root / 'profile').as_uri(), '--headless',
                    '--norestore', '--nodefault', '--nofirststartwizard', '--convert-to', 'pdf', '--outdir',
                    str(root), str(path)], env=env, timeout=60, check=True, stdout=subprocess.DEVNULL)
    return inspect_pdf(root / 'torsion.pdf')


with tempfile.TemporaryDirectory(prefix='union-paged-reader-') as temporary:
    folder = Path(temporary).resolve()
    subprocess.run(['node', str(Path(__file__).with_name('pagedExport.fixture.mjs')), str(folder)], check=True)
    original = inspect_pdf(folder / 'out/torsion.pdf')
    writer = inspect_word(folder / 'out/torsion.docx', folder)
    print(f'Poppler verified {original} PDF pages and {writer} Writer pages. Native edits and image survived.')
