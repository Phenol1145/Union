"""Build each guest outside Union and exercise both plugin groups in Chromium."""
import csv
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
import xml.etree.ElementTree as ET

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[2]


def independent(home):
    source = ROOT / 'examples/workflow-views'
    build = home / 'views'
    shutil.copytree(source, build, ignore=shutil.ignore_patterns('dist', 'node_modules'))
    entries = json.loads((build / 'catalog.json').read_text())
    assert len(entries) == 12
    for key in entries:
        subprocess.run(['node', 'build.mjs', key], check=True, cwd=build, stdout=subprocess.DEVNULL)
    return build / 'dist'


def exercise(page, url, dist):
    page.set_default_timeout(10000)
    page.goto(url)
    expect(page.get_by_role('option')).to_have_count(3)
    loaded = set()
    button = lambda name: page.get_by_role('button', name=name, exact=True)
    field = lambda name: page.get_by_label(name, exact=True)
    def choose(key):
        link = page.locator(f'nav a[href="#{key}"]')
        link.click()
        expect(link).to_have_attribute('aria-current', 'page')

    frame = page.frame_locator('iframe')
    picker = page.locator('input[type=file]')
    files = lambda key: [dist / key / f for f in ('manifest.json', 'view.js')]

    def mount(key):
        expect(page.locator(f'nav a[href="#{key}"]')).to_have_attribute('aria-current', 'page')
        picker.set_input_files(files(key))
        button('确认挂载').click()
        expect(button('卸载视图')).to_be_visible()
        expect(frame.locator('header')).to_contain_text(key, ignore_case=True)
        assert page.locator('iframe').get_attribute('sandbox') == 'allow-scripts'
        loaded.add(key)

    def unload():
        button('卸载视图').click()
        expect(page.locator('iframe')).to_have_count(0)

    def draft(key, text):
        mount(key)
        frame.locator('textarea,input').fill(text)
        frame.get_by_role('button', name='采用草稿').click()
        expect(page.locator('main section:visible form input,main section:visible form textarea').first).to_have_value(text)
        unload()

    def download(name):
        with page.expect_download() as info:
            button(name).click()
        return info.value.path().read_bytes()

    # Review must fail closed on another slot or digest, leaving the built-in path usable.
    picker.set_input_files(files('unidata'))
    expect(page.get_by_role('alert')).to_contain_text('不符')
    bad = dist / 'view.js'
    bad.write_text('throw Error()')
    picker.set_input_files([files('unisearch')[0], bad])
    expect(button('确认挂载')).to_have_count(0)
    expect(page.locator('iframe')).to_have_count(0)
    button('加载随附视图').click()
    button('确认挂载').click()
    unload()
    field('检索原文').fill('光合作用')
    button('检索').click()
    expect(page.get_by_role('option')).to_have_count(2)
    if os.getenv('UNION_DESK_SCREENSHOT'):
        page.screenshot(path=os.environ['UNION_DESK_SCREENSHOT'], full_page=True)
    mount('unisearch')
    frame.locator('input').fill('第 8 页')
    expect(frame.locator('button:visible')).to_have_count(1)
    frame.locator('button:visible').click()
    expect(page.locator('blockquote')).to_contain_text('叶绿素')
    choose('unidata')
    expect(page.locator('iframe')).to_have_count(0)
    mount('unidata')
    frame.locator('button').first.click()
    expect(page.locator('blockquote')).to_contain_text('光能')
    unload()
    listing = page.get_by_role('listbox')
    listing.press('ArrowDown')
    listing.press('Enter')
    expect(page.locator('blockquote')).to_contain_text('叶绿素')
    choose('unikeys')
    mount('unikeys')
    frame.locator('[data-id=jk]').click()
    expect(page.get_by_role('radio', name='字母键 K J')).to_be_checked()
    button('应用绑定').click()
    choose('unisearch')
    field('检索原文').press('End')
    field('检索原文').press('k')
    expect(field('检索原文')).to_have_value('光合作用k')
    listing.press('ArrowUp')
    expect(listing).to_have_attribute('aria-activedescendant', 'hit-1')
    listing.press('k')
    expect(listing).to_have_attribute('aria-activedescendant', 'hit-0')
    listing.press('j')
    listing.press('Enter')
    expect(page.locator('blockquote')).to_contain_text('叶绿素')
    choose('unidit')
    mount('unidit')
    frame.locator('[data-id=page]').click()
    expect(page.locator('section:not(.plugin) .review')).to_contain_text('page · integer')
    choose('unipapers')
    draft('unipapers', '观察色素')
    field('旁注').press('End')
    field('旁注').press('j')
    expect(field('旁注')).to_have_value('观察色素j')
    button('保存批注').click()
    expect(page.get_by_text('已保存，查看交付预览')).to_be_visible()
    choose('unianki')
    draft('unianki', '叶绿素吸收什么光？')
    expect(field('背面')).to_have_value('叶绿素吸收红光和蓝光。')
    button('确认制卡').click()
    page.get_by_text('已保存，查看交付预览').click()
    expect(page.locator('section:visible .results button')).to_have_count(2)
    mount('unioffice')
    frame.locator('button').last.click()
    expect(page.locator('.review .text')).to_have_text('观察色素j')
    frame.locator('button').first.click()
    expect(page.locator('.review .text')).to_contain_text('什么光')
    expect(page.locator('section:visible .review')).to_contain_text('转换损失')
    content = download('下载 CSV').decode('utf-8-sig')
    rows = list(csv.DictReader(io.StringIO(content)))
    assert len(rows) == 1 and rows[0]['正面'] == '叶绿素吸收什么光？'
    assert rows[0]['原件位置'].endswith('#clip=leaves-8') and '内部备注，禁止投影' not in content
    page.reload()
    expect(page.locator('section:visible .results button')).to_have_count(2)
    field('成果关键词').fill('观察色素')
    button('重查成果').click()
    expect(page.locator('section:visible .results button')).to_have_count(1)
    print('PASS #16 – 7 independent guests, key scope, selection, note, card, standalone CSV, lookup', flush=True)

    jobs = page.locator('article')
    latest = jobs.first
    choose('unidesign')
    draft('unidesign', '生物 & 观察')
    button('保存画板').click()
    expect(latest).to_have_attribute('data-status', 'succeeded')
    choose('unilab')
    choose('unidesign')
    button('重开画板').click()
    expect(field('标题')).to_have_value('生物 & 观察')
    expect(page.locator('img')).to_be_visible()
    svg = ET.fromstring(download('导出 SVG'))
    assert svg.tag.endswith('svg') and '生物 & 观察' in ''.join(svg.itertext())
    choose('unichem')
    mount('unichem')
    frame.locator('[data-id=graphene]').click()
    expect(field('原子 B')).to_have_value('1')
    frame.locator('[data-id=nacl]').click()
    expect(field('原子 B')).to_have_value('4')
    button('测量距离').click()
    expect(latest).to_contain_text('2.8200 Å')
    field('原子 B').fill('9')
    button('测量距离').click()
    expect(latest).to_contain_text('ATOM_NOT_FOUND')
    expect(frame.locator('output')).to_contain_text('未完成')
    choose('unilab')
    draft('unilab', '2, 4, 6')
    button('计算统计量').click()
    expect(latest).to_contain_text('平均值 4')
    expect(latest).to_contain_text('95%')
    choose('unitime')
    draft('unitime', '计时恢复')
    mount('unitime')
    button('开始计时').click()
    expect(frame.locator('output')).to_have_text('进行中')
    operation = latest.get_attribute('data-operation')
    button('开始计时').click()
    expect(latest).to_contain_text('CLOCK_BUSY')
    expect(frame.locator('output')).to_have_text('进行中')
    unload()
    choose('unimanager')
    draft('unimanager', '研究任务')
    # Drop an already committed reply. Recovery must reuse the same operation.
    def lose_reply(route):
        response = route.fetch()
        assert response.ok
        route.abort()
    page.route('**/api/submit', lose_reply, times=1)
    button('创建任务').click()
    button('重试未确认的提交').click()
    expect(latest).to_contain_text('PRO-1')
    button('原号重试').click()
    expect(jobs).to_have_count(1)
    choose('unitime')
    page.reload()
    active = page.locator(f'article[data-operation="{operation}"]')
    expect(active).to_have_attribute('data-status', 'running')
    expect(page.locator('progress')).not_to_have_attribute('value', '0')
    mount('unitime')
    expect(frame.locator('output')).to_have_text('进行中')
    button('取消任务').click()
    expect(frame.locator('output')).to_have_text('已取消')
    expect(active).to_have_attribute('data-status', 'cancelled')
    unload()
    field('时长（秒）').fill('2')
    button('开始计时').click()
    expect(jobs).to_have_count(3)
    choose('unidata')
    page.wait_for_timeout(2200)
    choose('unitime')
    expect(latest).to_have_attribute('data-status', 'succeeded')
    expect(latest).to_contain_text('2 秒')
    assert loaded == {p.name for p in dist.iterdir() if p.is_dir()}
    print('PASS #17 – 5 independent guests, SVG, distance, failure, statistics, recovery, cancellation, lost receipt')


def main():
    with TemporaryDirectory() as folder, sync_playwright() as playwright:
        home = Path(folder)
        dist = independent(home)
        env = dict(PATH=os.environ['PATH'], HOME=folder, TMPDIR=folder)
        server = subprocess.Popen(['node', 'scripts/workflow/workbench.mjs'], cwd=ROOT, env=env,
                                  stdout=subprocess.PIPE, text=True)
        try:
            url = next(line.split()[-1] for line in server.stdout if line.startswith('Union Workbench '))
            browser = playwright.chromium.launch(chromium_sandbox=True, args=['--use-mock-keychain'], env=env)
            page = browser.new_page(viewport={'width':1280,'height':900})
            errors = []
            page.on('pageerror', lambda e: errors.append(str(e)))
            try:
                exercise(page, url, dist)
                assert not errors, errors
            except Exception:
                print('Browser errors', errors, 'Alerts', page.locator('[role=alert]').all_text_contents())
                raise
            finally:
                browser.close()
        finally:
            server.terminate()
            server.wait(timeout=20)


if __name__ == '__main__':
    main()
