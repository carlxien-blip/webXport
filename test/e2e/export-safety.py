"""After npm run build: python3 test/e2e/export-safety.py (requires installed Playwright).

Uses a temporary profile and headless Chromium. A dead proxy also covers loopback
WebSockets, preventing the extension from connecting to the user's real MCP servers.
Only the two HTTP fixture hosts below are fulfilled locally by Playwright.
"""
import asyncio
import json
import re
import tempfile
from pathlib import Path
from urllib.parse import urlparse
from playwright.async_api import async_playwright


async def main():
    root = Path(__file__).resolve().parents[2] / 'dist'
    requests = []
    async with async_playwright() as playwright:
        with tempfile.TemporaryDirectory(prefix='wxp-export-safety-') as profile:
            context = await playwright.chromium.launch_persistent_context(
                profile, executable_path=playwright.chromium.executable_path,
                headless=False, ignore_default_args=['--disable-extensions'],
                args=['--headless=new', f'--disable-extensions-except={root}', f'--load-extension={root}',
                      '--proxy-server=http://127.0.0.1:9', '--proxy-bypass-list=<-loopback>',
                      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
            try:
                async def route_handler(route):
                    request = route.request
                    if urlparse(request.url).hostname not in ('one.alimama.com', 'fixture.example'):
                        await route.abort()
                    elif request.url.endswith('/export'):
                        requests.append(json.loads(request.post_data or '{}'))
                        await route.fulfill(status=403, content_type='application/json', body='{"error":"fixture denied"}')
                    else:
                        await route.fulfill(status=200, content_type='text/html', body='<!doctype html><button id="export" onclick="window.exports=(window.exports||0)+1">导出</button>')

                await context.route(re.compile(r'^https?://'), route_handler)
                worker = context.service_workers[0] if context.service_workers else await context.wait_for_event('serviceworker', timeout=15000)
                extension_id = worker.url.split('/')[2]
                page = await context.new_page()
                await page.goto(f'chrome-extension://{extension_id}/src/welcome/index.html')
                alarm = await worker.evaluate("chrome.alarms.get('webxport.mcp.scan')")
                assert alarm['periodInMinutes'] == 0.5, alarm

                # Open controlled fixture tabs before Chrome's tabs API reloads them.
                # This lets Playwright intercept their very first navigation too.
                targets = {}
                for host in ('one.alimama.com', 'fixture.example'):
                    tab = await context.new_page()
                    await tab.goto(f'https://{host}/wxp-fixture')
                    assert await tab.locator('#export').count() == 1
                    targets[host] = tab

                selector = {'css': '#export', 'xpath': '', 'textContent': '导出', 'tagName': 'BUTTON', 'attributes': {}}
                base = {'id': 'dates', 'name': '指定日期测试', 'targetUrl': 'https://one.alimama.com/wxp-fixture',
                        'steps': [{'kind': 'click', 'selector': selector, 'recordedAt': 1}],
                        'schedule': {'timeOfDay': ''}, 'archive': {'folderName': 'wxp-fixture'},
                        'runs': [], 'createdAt': 1, 'updatedAt': 1}
                request = {'requestId': 'fixture', 'type': 'xmlhttprequest', 'startedAt': 1,
                           'url': 'https://one.alimama.com/export', 'method': 'POST',
                           'bodyText': '{"begin":"2026-12-09","end":"2026-12-09"}'}
                dates = {**base, 'apiChains': [{'downloadId': 1, 'downloadFilename': 'report.csv',
                         'submit': request, 'polls': [], 'final': {**request, 'url': 'https://one.alimama.com/report.csv', 'method': 'GET'},
                         'confidence': 'high', 'reasons': ['fixture']}],
                         'apiParams': [{'name': key + '_date', 'type': 'date', 'chainIndex': 0, 'paths': ['/' + key],
                                        'sample': '2026-12-09', 'default': value}
                                       for key, value in [('begin', '2026-11-25'), ('end', '2026-12-09')]]}
                click = {**base, 'id': 'no-file', 'name': '无文件测试', 'targetUrl': 'https://fixture.example/wxp-fixture',
                         'apiChains': [], 'apiParams': [], 'replayMode': 'click'}
                await worker.evaluate("scripts=>chrome.storage.local.set({'webxport.scripts.v1':{scripts}})", [dates, click])

                async def run(script_id):
                    reply = await page.evaluate("id=>chrome.runtime.sendMessage({type:'script/run',id})", script_id)
                    assert reply['type'] == 'ok', reply
                    for _ in range(250):
                        result = await worker.evaluate("async id=>{const d=await chrome.storage.local.get('webxport.scripts.v1');return d['webxport.scripts.v1'].scripts.find(s=>s.id===id).runs[0]||null}", script_id)
                        if result:
                            return result
                        await asyncio.sleep(0.2)
                    raise AssertionError('未取得运行结果: ' + script_id)

                date_result = await run('dates')
                assert date_result['status'] == 'failed' and '未改用页面默认日期' in date_result['error'] and '403' in date_result['error'], date_result
                assert requests == [{'begin': '2026-11-25', 'end': '2026-12-09'}], requests
                assert await targets['one.alimama.com'].evaluate('window.exports||0') == 0
                empty_result = await run('no-file')
                assert empty_result['status'] == 'failed' and '未下载到文件' in empty_result['error'] and empty_result['downloadedFiles'] == [], empty_result
                assert await targets['fixture.example'].evaluate('window.exports||0') == 1
                print(json.dumps({'native_scan_period_minutes': alarm['periodInMinutes'],
                      'date_guard': {'status': date_result['status'], 'clicked_default_export': False, 'request_dates': requests[0]},
                      'no_download': {'status': empty_result['status'], 'files': empty_result['downloadedFiles'], 'click_executed': True}}, ensure_ascii=False))
            finally:
                await context.close()


asyncio.run(main())
