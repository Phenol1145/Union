"""Local paged-output worker. Input and output travel over pipes, never via document paths."""
import base64
import hashlib
import json
import sys
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo


def print_pdf(html):
    from playwright.sync_api import sync_playwright

    with sync_playwright() as tools:
        browser = tools.chromium.launch(headless=True, chromium_sandbox=True)
        try:
            ctx = browser.new_context(offline=True, java_script_enabled=False, service_workers='block')
            page = ctx.new_page()
            page.set_default_timeout(15000)
            page.emulate_media(media='print')
            page.set_content(html, wait_until='load')
            # Changing the viewport to the printable width lets us reject overfull columns.
            width = 126 if sys.argv[2] == 'a5' else 174
            page.set_viewport_size({'width': int(width * 96 / 25.4), 'height': 1024})
            metrics = page.evaluate("""async () => {
              await document.fonts.ready
              const images = [...document.images].every(img => img.complete && img.naturalWidth)
              const overflow = [...document.querySelectorAll('body,th,td,pre,h1,figure')].some(
                e => e.scrollWidth > e.clientWidth + 1)
              return {images, overflow}
            }""")
            if not metrics['images'] or metrics['overflow']:
                raise ValueError('layout')
            return page.pdf(prefer_css_page_size=True, print_background=True, tagged=True)
        finally:
            browser.close()


def read_pdf(blob):
    import pypdfium2 as pdf
    import pypdfium2.raw as raw

    if not blob.startswith(b'%PDF-') or not blob.rstrip().endswith(b'%%EOF'):
        raise ValueError('PDF')
    pages = []
    with pdf.PdfDocument(blob) as document:
        if not 0 < len(document) <= 500:
            raise ValueError('page count')
        for page in document:
            width, height = page.get_size()
            text = page.get_textpage()
            try:
                body = text.get_text_range()
                if '\ufffd' in body or '\0' in body:
                    raise ValueError('glyph')
                for i in range(text.count_rects()):
                    x0, y0, x1, y1 = text.get_rect(i)
                    if min(x0, y0, width - x1, height - y1) < 1:
                        raise ValueError('bounds')
                images = len(list(page.get_objects(filter=[raw.FPDF_PAGEOBJ_IMAGE])))
                pages.append(dict(width=width, height=height, text=body, images=images))
            finally:
                text.close()
                page.close()
    return dict(pages=pages)


def package_docx(parts):
    output = BytesIO()
    with ZipFile(output, 'w') as package:
        for name, data in parts.items():
            content = base64.b64decode(data, validate=True) if name.endswith('.png') else data.encode('utf-8')
            package.writestr(ZipInfo(name), content, compress_type=ZIP_DEFLATED)
    return output.getvalue()


def read_docx(blob):
    from docx import Document
    from docx.table import Table
    from docx.oxml.ns import qn

    with ZipFile(BytesIO(blob)) as archive:
        parts = archive.infolist()
        if len(parts) > 4096 or sum(p.file_size for p in parts) > 64 * 1024**2:
            raise ValueError('package size')
        if len(set(archive.namelist())) != len(parts) or archive.testzip():
            raise ValueError('package')
    doc = Document(BytesIO(blob))
    if any(rel.is_external for rel in doc.part.package.iter_rels()):
        raise ValueError('external link')
    tables, paragraphs, images, order = [], [], [], []
    for block in doc.iter_inner_content():
        if isinstance(block, Table):
            rows = [dict(cells=[dict(text=c.text) for c in row.cells]) for row in block.rows]
            repeat = bool(block.rows[0]._tr.xpath('./w:trPr/w:tblHeader'))
            tables.append(dict(header=rows[0], dataRows=rows[1:], repeatHeader=repeat))
            order.append('table')
            continue
        pictures = block._p.xpath('.//a:blip')
        if pictures:
            for picture in pictures:
                image = doc.part.related_parts[picture.get(qn('r:embed'))]
                if image.content_type != 'image/png':
                    raise ValueError('image')
                images.append(hashlib.sha256(image.blob).hexdigest())
                order.append('image')
        elif block.style.style_id not in ('CodeLabel', 'Question', 'Answer'):
            paragraphs.append(block.text)
            order.append('paragraph')
    return dict(tables=tables, images=images, paragraphs=paragraphs, order=order)


if __name__ == '__main__':
    operation = sys.argv[1]
    body = sys.stdin.buffer.read()
    try:
        if operation == 'pdf':
            output = print_pdf(body.decode('utf-8'))
        elif operation == 'docx':
            output = package_docx(json.loads(body))
        else:
            result = {'read-pdf': read_pdf, 'read-docx': read_docx}[operation](body)
            output = json.dumps(result, ensure_ascii=False).encode('utf-8')
    except ImportError:
        sys.exit(69)
    except Exception as error:
        if type(error).__module__.startswith('playwright'):
            sys.exit(69)
        sys.exit(65)
    sys.stdout.buffer.write(output)
