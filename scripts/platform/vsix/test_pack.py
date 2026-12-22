"""Fast negative cases for the packaged-file gate."""
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from pack import inspect
from notices import collect

META = {'publisher':'union','name':'unikeys','version':'2.0.0',
        'engines':{'vscode':'^1.85.0'},'main':'./out/extension.js'}


def fixture(extra=None, omit=None):
    items={
        '[Content_Types].xml': '<Types/>',
        'extension.vsixmanifest': '<Metadata><Identity Publisher="union" Id="unikeys" Version="2.0.0"/></Metadata>',
        'extension/package.json': json.dumps(META),
        'extension/LICENSE.txt': 'MIT License',
        'extension/readme.md': '# Test',
        'extension/out/extension.js': 'module.exports={}',
        'extension/media/editor.html': '<input>',
    }
    items.update(extra or {})
    result=BytesIO()
    with ZipFile(result,'w') as z:
        for k,v in items.items():
            if k!=omit:
                z.writestr(k,v)
    result.seek(0)
    return result


class Packaging(unittest.TestCase):
    def test_runtime_files(self):
        self.assertEqual(META,inspect(fixture()))
        for path in ['extension/media/editor.html','extension/out/extension.js','extension/LICENSE.txt']:
            with self.subTest(path=path), self.assertRaises(ValueError):
                inspect(fixture(omit=path))

    def test_unsafe_names(self):
        for path in ['extension/../escape','extension/.env','extension/scripts/build.js',
                     'extension/media/a.sqlite','extension/OUT/EXTENSION.JS','extension/log.txt:part',
                     'extension//media/b.txt','extension/test/fixture.js']:
            with self.subTest(path=path), self.assertRaises(ValueError):
                inspect(fixture({path:'data'}))

    def test_tampering(self):
        for change in [{'extension/package.json':json.dumps({**META,'version':'3.0.0'})},
                       {'extension/readme.md':'ghp_'+'A'*36}]:
            with self.assertRaises(ValueError):
                inspect(fixture(change))

    def test_stylesheet_assets(self):
        css={'extension/media/view.css':'a{background:url("images/loading.gif")}b{mask:url(#id)}'}
        with self.assertRaises(ValueError):
            inspect(fixture(css))
        self.assertEqual(META,inspect(fixture({**css,'extension/media/images/loading.gif':'asset'})))

    def test_transitive_license_is_required(self):
        with TemporaryDirectory() as temporary:
            root=Path(temporary)
            direct=root/'node_modules/a'
            indirect=direct/'node_modules/@team/b'
            indirect.mkdir(parents=True)
            (direct/'package.json').write_text(json.dumps({
                'name':'a','version':'1.0.0','dependencies':{'@team/b':'1.0.0'}}))
            (direct/'LICENSE').write_text('direct license')
            (indirect/'package.json').write_text(json.dumps({'name':'@team/b','version':'1.0.0'}))
            with self.assertRaisesRegex(ValueError,'Missing license'):
                collect(root,root,[direct])
            (indirect/'License.md').write_text('transitive license')
            self.assertEqual(2,collect(root,root,[direct]))
            all_licenses=(root/'notices/DEPENDENCIES.txt').read_text()
            self.assertIn('transitive license',all_licenses)
            self.assertIn('@team/b@1.0.0',all_licenses)


if __name__=='__main__':
    unittest.main()
