"""Isolated browser fixtures for scanning, shared bin counts, labels and Library.

Imported by test_portal.py. All Auth, REST and Storage traffic is intercepted;
real PostgreSQL authorization/atomicity is covered by the SQL suites.
"""
import copy
import base64
import json
import uuid
from urllib.parse import parse_qs, urlsplit

import fitz


class UpgradeBackendMixin:
    def __init__(self):
        super().__init__()
        self.templates = []
        self.template_requests = {}
        self.count_sessions = {}
        self.count_observations = {}
        self.count_requests = {}
        self.count_attempts = []
        self.lose_next_count_apply = False
        self.library_resources = []
        self.library_posts = []
        self.library_comments = []
        self.library_files = {}
        self.library_attempts = []
        self.fail_next_library_upload = False
        self.lose_next_library_insert = False
        self.bad_library_signed_url = False
        self.barcode_links = {}
        self.bin_barcode_links = {}
        self.barcode_link_requests = {}
        self.fail_next_barcode_link = False

    def authorize_api(self, route):
        if urlsplit(route.request.url).path.endswith('/rest/v1/rpc/inventory_tag_links'):
            links = [{'tag_id': c['tag_id'], 'inventory_item_id': c['inventory_item_id']}
                     for c in self.drafts.values() if c.get('inventory_item_id')]
            self.upgrade_reply(route, links)
            return False
        if urlsplit(route.request.url).path.endswith('/rest/v1/rpc/inventory_barcode_links'):
            links = [dict(barcode=code, inventory_item_id=item_id, inventory_bin_id=None) for code, item_id in self.barcode_links.items()]
            links += [dict(barcode=code, inventory_item_id=None, inventory_bin_id=bin_id) for code, bin_id in self.bin_barcode_links.items()]
            self.upgrade_reply(route, links)
            return False
        return super().authorize_api(route)

    @staticmethod
    def upgrade_reply(route, data, status=200):
        route.fulfill(status=status, content_type='application/json', body=json.dumps(data),
                      headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
                               'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS'})

    def upgrade_route(self, route):
        request = route.request
        parsed = urlsplit(request.url)
        path = parsed.path.split('/rest/v1/', 1)[-1]
        count = path.startswith('inventory_count_') or path.startswith('rpc/inventory_count_')
        labels = path == 'label_templates' or path == 'rpc/save_label_template'
        links = path in ['rpc/link_inventory_barcode', 'rpc/link_inventory_bin_barcode']
        library = path.startswith('team_library_') or '/otr-team-library' in parsed.path
        if not (count or labels or library or links):
            return False
        if request.method == 'OPTIONS':
            self.upgrade_reply(route, {})
            return True
        if not self.authorize_api(route):
            return True
        try:
            if count:
                self.count_route(route, path)
            elif labels:
                self.template_route(route, path)
            elif links:
                self.barcode_link_route(route)
            else:
                self.library_route(route, path)
        except Exception as error:
            self.errors.append('Upgrade fixture: ' + repr(error))
            self.upgrade_reply(route, {'message': str(error)}, 500)
        return True

    def route(self, route):
        if self.upgrade_route(route):
            return
        return super().route(route)

    def barcode_link_route(self, route):
        request = route.request
        data = request.post_data_json
        actor = self.actor(request, data)
        self.attempts.append(dict(path=urlsplit(request.url).path.split('/rest/v1/',1)[-1], method='POST', data=copy.deepcopy(data), headers=dict(request.headers)))
        code, item_id, request_id = data['p_code'], data.get('p_item_id'), data['p_request_id']
        if request_id in self.barcode_link_requests:
            return self.upgrade_reply(route, self.barcode_link_requests[request_id])
        if self.fail_next_barcode_link:
            self.fail_next_barcode_link = False
            return self.upgrade_reply(route, {'message': 'Barcode link interrupted'}, 503)
        target_id = item_id or data['p_bin_id']
        links = self.barcode_links if item_id else self.bin_barcode_links
        existing = links.get(code)
        if existing and existing != target_id:
            return self.upgrade_reply(route, {'message': 'This barcode already identifies another stock record.', 'code': '23505'}, 409)
        if item_id:
            self.find_item(item_id)
        else:
            assert any(b['id'] == target_id for b in self.bins)
        links[code] = target_id
        result = dict(code=code, inventory_item_id=item_id, inventory_bin_id=None if item_id else target_id, actor_initials=actor)
        self.barcode_link_requests[request_id] = result
        self.writes.append(self.attempts[-1])
        self.upgrade_reply(route, result)

    def template_route(self, route, path):
        request = route.request
        if request.method == 'GET':
            return self.upgrade_reply(route, copy.deepcopy(list(reversed(self.templates))))
        data = request.post_data_json
        self.attempts.append(dict(path=path, method=request.method, data=copy.deepcopy(data), headers=dict(request.headers)))
        request_id = data.get('p_request_id', data.get('request_id'))
        if request_id in self.template_requests:
            return self.upgrade_reply(route, self.template_requests[request_id])
        field = lambda name, default=None: data.get('p_' + name, data.get(name, default))
        key = field('template_key') or str(uuid.uuid4())
        previous = next((t for t in reversed(self.templates) if t['template_key'] == key), None)
        if field('expected_revision', 0) != (previous['revision'] if previous else 0):
            return self.upgrade_reply(route, {'message': 'This template changed. Reload it before saving.', 'code': '40001'}, 409)
        row = dict(id=str(uuid.uuid4()), template_key=key, revision=(previous['revision'] if previous else 0) + 1,
                   name=field('name'), label_type=field('label_type'), width_mm=field('width_mm'),
                   height_mm=field('height_mm'), config=copy.deepcopy(field('config', {})),
                   created_at='2026-12-08T12:00:00Z', created_by=self.auth_user(self.api_role(request)[1])['id'])
        self.templates.append(row)
        self.template_requests[request_id] = copy.deepcopy(row)
        self.writes.append(self.attempts[-1])
        return self.upgrade_reply(route, row)

    def count_result(self, session):
        return dict(session=copy.deepcopy(session), observations=copy.deepcopy(list(self.count_observations[session['id']].values())))

    def current_bin_rows(self, bin_id):
        return sorted([copy.deepcopy(i) for i in self.items if i.get('inventory_bin_id') == bin_id], key=lambda i: i['id'])

    def count_route(self, route, path):
        request = route.request
        if request.method == 'GET':
            query = parse_qs(urlsplit(request.url).query)
            rows = list(self.count_sessions.values()) if path == 'inventory_count_sessions' else [row for group in self.count_observations.values() for row in group.values()]
            for field in ['id', 'bin_id', 'session_id', 'status']:
                if field in query and query[field][0].startswith('eq.'):
                    rows = [r for r in rows if str(r.get(field)) == query[field][0][3:]]
            return self.upgrade_reply(route, copy.deepcopy(rows))
        data = request.post_data_json
        self.count_attempts.append(dict(path=path, data=copy.deepcopy(data)))
        self.attempts.append(dict(path=path, method=request.method, data=copy.deepcopy(data), headers=dict(request.headers)))
        request_id = data['p_request_id']
        if request_id in self.count_requests:
            return self.upgrade_reply(route, self.count_requests[request_id])
        operation = path.rsplit('_', 1)[-1]
        if operation == 'start':
            physical_bin = next(b for b in self.bins if b['id'] == data['p_bin_id'])
            session = dict(id=request_id, bin_id=physical_bin['id'], status='open', revision=1,
                           baseline=self.current_bin_rows(physical_bin['id']), bin_snapshot=copy.deepcopy(physical_bin),
                           created_by=self.auth_user(self.api_role(request)[1])['id'], created_at='2026-12-08T12:00:00Z',
                           updated_at='2026-12-08T12:00:00Z', apply_request_id=None, apply_result=None)
            self.count_sessions[session['id']] = session
            self.count_observations[session['id']] = {}
        else:
            session = self.count_sessions[data['p_session_id']]
            if session['revision'] != data['p_expected_revision'] or session['status'] != 'open':
                return self.upgrade_reply(route, {'message': 'This count session changed. Reload it before continuing.', 'code': '40001'}, 409)
            observations = self.count_observations[session['id']]
            if operation == 'observe':
                item_id = data.get('p_item_id')
                key = item_id or 'unknown:' + data.get('p_raw_code', '')
                observations[key] = dict(session_id=session['id'], observation_key=key, item_id=item_id,
                                         raw_code=data.get('p_raw_code'), counted_quantity=data.get('p_quantity'),
                                         excluded=data.get('p_excluded', False), needs_recount=False,
                                         request_id=request_id, observed_by=self.auth_user(self.api_role(request)[1])['id'],
                                         updated_at='2026-12-08T12:00:00Z')
            elif operation == 'rebase':
                before = {i['id']: i for i in session['baseline']}
                current = self.current_bin_rows(session['bin_id'])
                for item_id, row in observations.items():
                    if not row.get('item_id') or row.get('excluded'):
                        continue
                    previous = before.get(item_id)
                    after = next((i for i in current if i['id'] == item_id), None)
                    if previous != after:
                        row['needs_recount'] = True
                session['baseline'] = current
                session['bin_snapshot'] = copy.deepcopy(next(b for b in self.bins if b['id'] == session['bin_id']))
            elif operation == 'cancel':
                session['status'] = 'cancelled'
            elif operation == 'apply':
                if session['baseline'] != self.current_bin_rows(session['bin_id']) or session['bin_snapshot'] != next(b for b in self.bins if b['id'] == session['bin_id']):
                    return self.upgrade_reply(route, {'message': 'Inventory changed since this count started. Review the changes and recount affected items.', 'code': '40001'}, 409)
                baseline_ids = {i['id'] for i in session['baseline']}
                included = [o for o in observations.values() if not o.get('excluded')]
                if any(o['item_id'] not in baseline_ids or o.get('needs_recount') for o in included):
                    return self.upgrade_reply(route, {'message': 'Resolve unexpected items and recount changed items before applying.', 'code': '40001'}, 409)
                actor = self.actor(request, data)
                changed = 0
                for row in included:
                    if row['counted_quantity'] is None:
                        continue
                    item = self.find_item(row['item_id'])
                    before = copy.deepcopy(item)
                    different = item['quantity'] != row['counted_quantity']
                    item['quantity'] = row['counted_quantity']
                    item['status'] = 'Out of Stock' if item['quantity'] == 0 else 'In Stock'
                    item.update(verification_status='Verified',verified_at='2026-12-08T12:00:00Z',verified_by=actor)
                    self.event('quantity_corrected' if different else 'verification_changed', actor, before, item, request_id=request_id)
                    changed += int(different)
                session['status'] = 'applied'
                session['apply_request_id'] = request_id
                session['apply_result'] = dict(changed_count=changed, counted_count=len(included),verified_count=len(included),
                                               not_counted_count=len(baseline_ids) - len(included),
                                               applied_by=self.auth_user(self.api_role(request)[1])['id'],
                                               actor_initials=actor, applied_at='2026-12-08T12:00:00Z')
            else:
                raise AssertionError('Unexpected count operation ' + operation)
            session['revision'] += 1
        result = self.count_result(session)
        self.count_requests[request_id] = copy.deepcopy(result)
        self.writes.append(self.attempts[-1])
        if operation == 'apply' and self.lose_next_count_apply:
            self.lose_next_count_apply = False
            route.abort('connectionreset')
            return
        self.upgrade_reply(route, result)

    def library_route(self, route, path):
        request = route.request
        parsed = urlsplit(request.url)
        query = parse_qs(parsed.query)
        if '/storage/v1/' in parsed.path:
            storage_path = parsed.path.split('otr-team-library/', 1)[-1]
            if '/sign/' in parsed.path and request.method == 'POST':
                if self.bad_library_signed_url:
                    return self.upgrade_reply(route, {'signedURL': 'https://example.com/foreign-download'})
                return self.upgrade_reply(route, {'signedURL': '/object/sign/otr-team-library/' + storage_path + '?token=fixture'})
            if request.method == 'GET':
                return route.fulfill(status=200, content_type='image/png', body=self.library_files[storage_path])
            self.library_attempts.append(dict(path=parsed.path, method=request.method, headers=dict(request.headers)))
            if request.method == 'DELETE':
                for name in (request.post_data_json or {}).get('prefixes', [storage_path]):
                    self.library_files.pop(name, None)
                return self.upgrade_reply(route, {})
            if self.fail_next_library_upload:
                self.fail_next_library_upload = False
                return self.upgrade_reply(route, {'message': 'Fixture upload interrupted'}, 503)
            self.library_files[storage_path] = request.post_data_buffer
            return self.upgrade_reply(route, {'Key': storage_path})
        collection = {'team_library_resources': self.library_resources, 'team_library_posts': self.library_posts,
                      'team_library_comments': self.library_comments}[path]
        if request.method == 'GET':
            rows = [r for r in collection if not r.get('archived') and r.get('status') != 'archived']
            for field in ['id', 'post_id']:
                if query.get(field, [''])[0].startswith('eq.'):
                    rows = [r for r in rows if r.get(field) == query[field][0][3:]]
            return self.upgrade_reply(route, copy.deepcopy(rows))
        data = request.post_data_json or {}
        self.library_attempts.append(dict(path=path, method=request.method, data=copy.deepcopy(data), headers=dict(request.headers)))
        if request.method == 'POST':
            existing = next((r for r in collection if r['id'] == data['id']), None)
            if existing is not None:
                return self.upgrade_reply(route, {'message': 'Duplicate request ID', 'code': '23505'}, 409)
            row = existing or dict(copy.deepcopy(data), revision=1, created_at='2026-12-08T12:00:00Z',
                                   created_by=self.auth_user(self.api_role(request)[1])['id'], author_name='Fixture crew member')
            if path == 'team_library_resources':
                row.setdefault('status', 'pending' if row['kind'] == 'file' else 'ready')
                row.setdefault('file_deleted', False)
            else:
                row.setdefault('archived', False)
            if existing is None:
                collection.append(row)
            if self.lose_next_library_insert:
                self.lose_next_library_insert = False
                route.abort('connectionreset')
                return
        elif request.method == 'PATCH':
            row = next(r for r in collection if r['id'] == query['id'][0][3:])
            if query.get('revision', [''])[0] != 'eq.' + str(row['revision']):
                return self.upgrade_reply(route, [])
            if path == 'team_library_resources' and data.get('status') == 'ready' and row.get('kind') == 'file' and row.get('storage_path') not in self.library_files:
                return self.upgrade_reply(route, {'message': 'Complete the file upload before publishing.'}, 400)
            row.update(copy.deepcopy(data))
            row['revision'] += 1
        else:
            raise AssertionError('Unexpected Library operation ' + request.method)
        return self.upgrade_reply(route, [copy.deepcopy(row)])


def install_camera_fixture(page):
    """Use a real stoppable MediaStream while keeping hardware out of CI."""
    page.evaluate("""() => {
      window.__cameraCalls=0;window.__cameraReads=[];
      window.BarcodeDetector=class {
        static async getSupportedFormats(){return ['qr_code','code_39','code_128'];}
        async detect(){return window.__cameraReads.map(row=>({...row}));}
      };
      const getUserMedia=async()=>{
        window.__cameraCalls++;
        const canvas=document.createElement('canvas');canvas.width=320;canvas.height=240;
        canvas.getContext('2d').fillRect(0,0,320,240);
        window.__cameraCanvas=canvas;
        window.__cameraStream=canvas.captureStream(10);
        window.__cameraTrack=window.__cameraStream.getVideoTracks()[0];
        return window.__cameraStream;
      };
      if(!navigator.mediaDevices)Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{}});
      Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:getUserMedia});
    }""")


def barcode_checks(page, backend, sign_in):
    page.evaluate('openBarcodeScanner()')
    page.wait_for_selector('#barcodeHome.active')
    stock_before = copy.deepcopy(backend.items)
    page.evaluate("acceptInventoryBarcode('OTR:BIN:E92-018-A')")
    page.wait_for_selector('#binDetail.active')
    assert page.evaluate('currentInventoryBin.bin_code') == 'E92-018-A'
    for value in ['E92-002', 'OTR:BIN:E92-002']:
        page.evaluate('openBarcodeScanner()')
        page.evaluate('(value)=>acceptInventoryBarcode(value)', value)
        page.wait_for_selector('#binDetail.active')
        assert page.evaluate('currentInventoryBin.bin_code') == 'E92-002'
    page.evaluate('openBarcodeScanner()')
    page.fill('#barcodeValue', 'TAG-E92-002-L249-C599823B')
    page.locator('#barcodeValue').press('Enter')
    page.wait_for_selector('#inventoryDetail.active')
    assert page.evaluate('currentInventoryItem.inventory_code') == 'E92-002-L249'
    assert backend.items == stock_before
    # No record is created merely because a camera/scanner reads an unknown code.
    page.evaluate('openBarcodeScanner()')
    page.evaluate("acceptInventoryBarcode('UNKNOWN-BOX-123')")
    assert page.locator('#barcodeUnknownActions').is_visible()
    assert backend.items == stock_before
    page.get_by_role('button', name='Add Part', exact=True).click()
    page.wait_for_selector('#signIn.active')
    assert backend.items == stock_before
    sign_in(page, 'staff')
    page.wait_for_selector('#inventoryAdd.active')
    assert backend.items == stock_before
    page.evaluate('openBarcodeScanner()')
    page.evaluate("acceptInventoryBarcode('OEM-SHARED-COIL-42')")
    page.get_by_role('button', name='Link to Existing Part', exact=True).click()
    page.select_option('#barcodeLinkPart', backend.item('E92-KNOWN')['id'])
    page.fill('#barcodeLinkInitials', 'qa')
    page.check('#barcodeLinkConfirm')
    page.locator('#barcodeLinkSave').click()
    page.wait_for_selector('#inventoryDetail.active')
    assert backend.barcode_links['OEM-SHARED-COIL-42'] == backend.item('E92-KNOWN')['id']
    assert backend.items == stock_before
    page.evaluate('signOutPortal()')
    page.evaluate('openBarcodeScanner()')
    page.evaluate("acceptInventoryBarcode('OEM-SHARED-COIL-42')")
    page.wait_for_selector('#inventoryDetail.active')
    assert page.evaluate('currentInventoryItem.inventory_code') == 'E92-KNOWN'
    sign_in(page, 'staff')
    # Leaving the camera closes its actual MediaStream track.
    page.evaluate('openBarcodeScanner()')
    install_camera_fixture(page)
    page.evaluate('startBarcodeCamera()')
    page.wait_for_function('window.__cameraTrack?.readyState === "live"')
    page.evaluate("window.__cameraReads=[{rawValue:'E92-008'}]")
    page.wait_for_selector('#binDetail.active')
    page.wait_for_function('window.__cameraTrack.readyState === "ended"')
    assert backend.items == stock_before
    page.evaluate('openBarcodeScanner()')
    page.evaluate('window.__cameraReads=[]')
    page.evaluate('startBarcodeCamera()')
    page.wait_for_function('window.__cameraTrack?.readyState === "live"')
    page.evaluate("showScreen('home')")
    page.wait_for_function('window.__cameraTrack.readyState === "ended"')
    page.evaluate('openBarcodeScanner()')
    page.evaluate('startBarcodeCamera()')
    page.wait_for_function('window.__cameraTrack?.readyState === "live"')
    page.evaluate('signOutPortal()')
    page.wait_for_function('window.__cameraTrack.readyState === "ended"')
    # Camera denial leaves the keyboard/manual scan entry functional.
    page.evaluate('openBarcodeScanner()')
    page.evaluate("Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{throw new DOMException('Permission denied','NotAllowedError')}})")
    page.evaluate('startBarcodeCamera()')
    page.wait_for_function("document.getElementById('barcodeStatus').textContent.toLowerCase().match(/camera|permission|denied/)")
    assert page.locator('#barcodeValue').is_enabled()
    page.evaluate("acceptInventoryBarcode('E92-008')")
    page.wait_for_selector('#binDetail.active')
    assert backend.items == stock_before


def template_checks(page, backend, sign_in, assert_label_pdf):
    page.evaluate('openLabelTemplates()')
    page.wait_for_selector('#signIn.active')
    sign_in(page, 'staff')
    page.wait_for_selector('#labelTemplates.active')
    assert not backend.templates
    page.fill('#templateName', 'Shop support <layout>')
    page.fill('#templateHeading', '<img src=x onerror=alert(1)>')
    page.fill('#templateFooter', 'Support & spares')
    page.locator('#templateSaveButton').click()
    page.wait_for_function("document.getElementById('templateSaveStatus').textContent.includes('version 1')")
    assert len(backend.templates) == 1
    saved = copy.deepcopy(backend.templates[-1])
    assert saved['width_mm'] == 50.8 and saved['height_mm'] == 25.4
    page.fill('#templateFooter', 'Revised support & spares')
    page.locator('#templateSaveButton').click()
    page.wait_for_function("document.getElementById('templateSaveStatus').textContent.includes('version 2')")
    assert len(backend.templates) == 2 and backend.templates[0] == saved
    assert backend.templates[0]['template_key'] == backend.templates[1]['template_key']
    page.evaluate("openPartTag('E92-002-L249')")
    page.evaluate('preparePartTag()')
    page.wait_for_selector('#labelPrint.active')
    page.wait_for_selector('#labelTemplateSelect option[value="' + backend.templates[-1]['id'] + '"]', state='attached')
    page.select_option('#labelTemplateSelect', backend.templates[-1]['id'])
    assert page.locator('#labelPrintCanvas img').count() == 0
    assert page.locator('#labelPrintCanvas .part-tag-face').get_attribute('data-tag-id') == 'TAG-E92-002-L249-C599823B'
    assert '<IMG SRC=X ONERROR=ALERT(1)>' in page.inner_text('#labelPrintCanvas').upper()
    assert_label_pdf(page, 'custom-template-part-2x1.pdf', 144, 72)
    before = copy.deepcopy(backend.items)
    page.evaluate('currentLabelSvg()')
    page.evaluate('changeLabelCopies(2)')
    assert page.locator('#labelPrintCanvas .label-copy').count() == 2
    assert_label_pdf(page, 'part-two-copies-2x1.pdf', 144, 72, pages=2)
    assert backend.items == before
    page.evaluate("openBinLabel('E92-008')")
    assert page.input_value('#labelCopies') == '4'
    assert_label_pdf(page, 'four-box-sides-4x6.pdf', 288, 432, pages=4)
    page.evaluate('openLabelTemplates()')
    page.wait_for_selector('#labelTemplates.active')
    page.select_option('#templateMedia', 'custom')
    page.fill('#templateWidth', '80')
    page.fill('#templateHeight', '40')
    page.fill('#templateName', 'Oddball support tag')
    page.locator('#templateSaveButton').click()
    page.wait_for_function("document.getElementById('templateSaveStatus').textContent.includes('version')")
    assert backend.templates[-1]['width_mm'] == 80 and backend.templates[-1]['height_mm'] == 40


def direct_quantity_checks(page, backend, sign_in):
    page.evaluate("openInventoryDetail('SHOP-01')")
    page.evaluate('openInventoryQuantity()')
    page.wait_for_selector('#signIn.active')
    item = backend.item('SHOP-01')
    before = copy.deepcopy(item)
    sign_in(page, 'staff')
    page.wait_for_selector('#inventoryQuantity.active')
    page.wait_for_function('inventoryQuantityEdit.ready')
    assert page.input_value('#inventoryQuantityValue') == '8'
    assert item == before
    page.fill('#inventoryQuantityValue', '9')
    # Blank initials cannot save; a quantity correction is explicit and audited.
    attempts = len(backend.attempts)
    page.evaluate('saveInventoryQuantity()')
    assert len(backend.attempts) == attempts
    page.fill('#inventoryQuantityInitials', 'qa')
    page.locator('#inventoryQuantitySave').click()
    page.wait_for_selector('#inventoryDetail.active')
    assert item['quantity'] == 9
    assert backend.events[-1]['event_type'] == 'quantity_corrected'
    assert backend.events[-1]['actor_initials'] == 'QA'
    for key in ['inventory_bin_id', 'stock_category', 'platform', 'tag_id', 'condition', 'verification_status', 'source_metadata']:
        assert item.get(key) == before.get(key), key
    # Management and part detail both provide the focused action.
    page.evaluate('openInventoryItemManagement()')
    page.locator('#inventoryManagementEditQuantity').click()
    page.wait_for_function('inventoryQuantityEdit.ready')
    page.fill('#inventoryQuantityValue', '11')
    page.fill('#inventoryQuantityInitials', 'qa')
    item['quantity'] = 10
    item['updated_at'] = '2026-12-08T23:59:59Z'
    events = len(backend.events)
    page.locator('#inventoryQuantitySave').click()
    page.wait_for_function('!inventoryQuantityEdit.busy')
    assert item['quantity'] == 10 and len(backend.events) == events
    assert 'Reload Current Count' in page.inner_text('#inventoryQuantityStatus')
    assert page.locator('#inventoryQuantitySave').is_disabled()
    page.get_by_role('button', name='Reload Current Count', exact=True).click()
    page.wait_for_function('inventoryQuantityEdit.ready')
    assert page.input_value('#inventoryQuantityValue') == '10'
    page.evaluate('signOutPortal()')


def fill_barcode_part(page, name, quantity):
    page.wait_for_selector('#inventoryAdd.active')
    page.fill('#addItemName', name)
    page.fill('#addQty', str(quantity))
    page.select_option('#addCondition', 'New')
    page.fill('#addInitials', 'qa')


def assert_printed_qr(page, pdf, expected_code, output):
    """Decode actual Chromium print output after rasterizing at thermal 203 dpi."""
    with fitz.open(stream=pdf, filetype='pdf') as document:
        assert document.page_count == 1
        image = document[0].get_pixmap(dpi=203, alpha=False)
        assert abs(image.width - 406) <= 1 and abs(image.height - 203) <= 1, (image.width, image.height)
        png = image.tobytes('png')
    output.write_bytes(png)
    decoded = page.evaluate("""async(dataUrl)=>{
      const image=new Image();image.src=dataUrl;await image.decode();
      const canvas=document.createElement('canvas');canvas.width=image.width;canvas.height=image.height;
      const context=canvas.getContext('2d');context.drawImage(image,0,0);
      return decodeInventoryBarcodeImage(context.getImageData(0,0,canvas.width,canvas.height));
    }""", 'data:image/png;base64,' + base64.b64encode(png).decode())
    assert decoded == expected_code, ('Printed 2×1 QR could not be read at 203 dpi', decoded, expected_code)


def barcode_creation_checks(page, backend, assert_label_pdf, output):
    before = len(backend.items)
    page.evaluate('openBarcodeScanner()')
    page.get_by_role('button', name='Add Part + Label', exact=False).click()
    fill_barcode_part(page, 'Barcode-created cooling fan', 2)
    page.evaluate('addInventoryItem()')
    page.wait_for_selector('#labelPrint.active')
    assert len(backend.items) == before + 1
    added = next(item for item in backend.items if item['item_name'] == 'Barcode-created cooling fan')
    assert added.get('tag_id') and added['quantity'] == 2
    assert page.input_value('#labelCopies') == '1'
    pdf = assert_label_pdf(page, 'barcode-create-part-2x1.pdf', 144, 72)
    assert_printed_qr(page, pdf, added['tag_id'], output / 'printed-part-2x1-203dpi.png')
    # Quick repeat creation keeps its Barcode origin without adding stock on entry.
    assert page.locator('#labelPrintCanvas .part-tag-qr .label-scan-id').is_visible()
    page.locator('#barcodeAddAnotherPart').click()
    page.wait_for_selector('#inventoryAdd.active')
    assert page.input_value('#addItemName') == '' and page.input_value('#addQty') == '1'
    assert page.evaluate('barcodePendingCreation.type') == 'part'
    assert len(backend.items) == before + 1
    page.locator('#inventoryAddBack').click()
    assert page.evaluate('barcodePendingCreation') is None
    # The same printed identity opens the saved record after leaving creation.
    page.evaluate('openBarcodeScanner()')
    page.evaluate('(code)=>acceptInventoryBarcode(code)', added['tag_id'])
    page.wait_for_selector('#inventoryDetail.active')
    assert page.evaluate('currentInventoryItem.id') == added['id']
    # A post-save label failure retries preparation, never inventory insertion.
    page.evaluate('openBarcodeScanner()')
    page.evaluate("acceptInventoryBarcode('OEM-NEW-FAN-88')")
    page.get_by_role('button', name='Add Part', exact=True).click()
    fill_barcode_part(page, 'Barcode alias recovery hose', 3)
    backend.fail_next_barcode_link = True
    page.evaluate('addInventoryItem()')
    page.wait_for_selector('#barcodeLabelPreparationRetry')
    assert len(backend.items) == before + 2
    recovery = next(item for item in backend.items if item['item_name'] == 'Barcode alias recovery hose')
    assert recovery['quantity'] == 3
    first_request = backend.attempts[-1]['data']['p_request_id']
    page.locator('#barcodeLabelPreparationRetry').click()
    page.wait_for_selector('#labelPrint.active')
    assert len(backend.items) == before + 2 and recovery.get('tag_id')
    assert backend.barcode_links['OEM-NEW-FAN-88'] == recovery['id']
    retries = [a for a in backend.attempts if a['path'] == 'rpc/link_inventory_barcode' and a['data']['p_code'] == 'OEM-NEW-FAN-88']
    assert len(retries) == 2 and retries[0]['data']['p_request_id'] == retries[1]['data']['p_request_id'] == first_request
    page.evaluate('openBarcodeScanner()')
    page.evaluate("acceptInventoryBarcode('OEM-NEW-FAN-88')")
    page.wait_for_selector('#inventoryDetail.active')
    assert page.evaluate('currentInventoryItem.id') == recovery['id']
    # A blank-origin bin creation produces four box-side labels immediately.
    before_bins = len(backend.bins)
    page.evaluate('openBarcodeScanner()')
    page.get_by_role('button', name='Add Bin + Labels', exact=False).click()
    page.wait_for_selector('#binCreate.active')
    page.select_option('#binMake', 'BMW')
    page.select_option('#binModel', 'E92')
    page.select_option('#binSystem', 'Miscellaneous')
    page.fill('#binDescription', 'Barcode-created spare tools')
    page.fill('#binCreateInitials', 'qa')
    page.evaluate('createInventoryBin()')
    page.wait_for_selector('#labelPrint.active')
    assert len(backend.bins) == before_bins + 1
    assert page.input_value('#labelCopies') == '4'
    assert_label_pdf(page, 'barcode-create-bin-4x6.pdf', 288, 432, pages=4)


def fast_move_checks(page, backend):
    stock_before = copy.deepcopy(backend.items)
    page.evaluate("openAssignPartToBin('E92-008')")
    page.wait_for_selector('#binAssignPart.active')
    assert page.locator('#assignPartPicker').is_visible()
    assert not page.locator('#assignPartDestination').is_visible()
    choices = page.inner_text('#assignPartMatches')
    assert 'Coolant temperature sensor' in choices and 'Uncounted hardware' in choices
    assert 'Seal set' not in choices and 'Shop hose stock' not in choices
    page.evaluate("selectPartForBin('E92-KNOWN')")
    assert not page.locator('#assignPartPicker').is_visible()
    assert page.locator('#assignPartDestination').is_visible()
    assert page.input_value('#assignInventoryType') == ''
    assert page.locator('#assignPartCart').is_disabled()
    assert page.input_value('#assignBinSelect') == '__CHOOSE__'
    page.fill('#assignPartInitials', 'qa')
    attempts = len(backend.attempts)
    page.evaluate('assignSelectedPartToBin()')
    assert len(backend.attempts) == attempts and backend.items == stock_before
    # A preselected part goes directly to an explicit destination, without a
    # second item picker. A full move preserves its record and shared quantity.
    source = backend.item('F30-LOOSE-A')
    source_id = source['id']
    page.evaluate("openAssignPartToBin('','F30-LOOSE-A')")
    assert not page.locator('#assignPartPicker').is_visible()
    page.select_option('#assignInventoryType', 'Mobile')
    assert page.input_value('#assignPartCart') == '__CHOOSE__'
    page.select_option('#assignChassis', 'E92')
    assert page.locator('#assignBinSelect').is_enabled()
    page.select_option('#assignBinSelect', next(b['id'] for b in backend.bins if b['bin_code'] == 'E92-019'))
    assert page.input_value('#assignPartCart')=='E92-B' and page.locator('#assignPartCart').is_disabled()
    page.select_option('#assignBinSelect', next(b['id'] for b in backend.bins if b['bin_code'] == 'E92-018-A'))
    assert page.input_value('#assignPartCart')=='E92-A'
    page.select_option('#assignBinSelect', next(b['id'] for b in backend.bins if b['bin_code'] == 'E92-019'))
    assert page.input_value('#assignPartCart')=='E92-B'
    page.fill('#assignPartInitials', 'qa')
    page.evaluate('assignSelectedPartToBin()')
    page.wait_for_function('!binAssignmentPending')
    assert source['id'] == source_id and source['quantity'] == 1 and source['platform'] == 'E92'
    assert source['inventory_bin_id'] == next(b['id'] for b in backend.bins if b['bin_code'] == 'E92-019')
    backstock = backend.item('F30-LOOSE-B')
    page.evaluate("openAssignPartToBin('','F30-LOOSE-B')")
    page.select_option('#assignInventoryType', 'Backstock')
    assert page.input_value('#assignBinSelect') == ''
    assert page.locator('#assignPartCart').is_disabled()
    page.fill('#assignPartInitials', 'qa')
    page.evaluate('assignSelectedPartToBin()')
    page.wait_for_function('!binAssignmentPending')
    assert backstock['quantity'] == 2 and backstock['stock_category'] == 'Backstock'
    assert backstock['inventory_bin_id'] is None and backstock['cart_code'] is None


def confirm_count(page, quantity):
    page.fill('#binCountQty', str(quantity))
    page.locator('#binCountSaveObservation').click()
    page.wait_for_function('!binCount.busy && binCount.selection === null')


def approve_count(page):
    page.check('#binCountReviewConfirmed')
    page.fill('#binCountInitials', 'qa')
    page.locator('#binCountApply').click()
    page.wait_for_function('!binCount.busy')


def reconciliation_checks(page, backend, sign_in, base_url, output):
    page.evaluate('signOutPortal()')
    page.evaluate("openBinCount('E92-008')")
    page.wait_for_selector('#signIn.active')
    assert not backend.count_sessions
    sign_in(page, 'staff')
    page.wait_for_selector('#binReconciliation.active')
    page.locator('#binCountStart').click()
    page.wait_for_selector('#binCountScan')
    assert len(backend.count_sessions) == 1
    session_id = next(iter(backend.count_sessions))
    known = backend.item('E92-KNOWN')
    uncounted = backend.item('E92-UNKNOWN')
    zero = backend.item('E92-ZERO')
    before_counts = {i['id']: i['quantity'] for i in backend.items}
    page.locator('#binCountScan').click()
    page.wait_for_selector('#barcodeHome.active')
    page.fill('#barcodeValue', 'E92-KNOWN')
    page.locator('#barcodeValue').press('Enter')
    page.wait_for_selector('#binReconciliation.active #binCountQty')
    assert page.input_value('#binCountQty') == ''
    # Scanning identifies stock; it does not count one unit or copy expected qty.
    assert not backend.count_observations[session_id]
    assert {i['id']: i['quantity'] for i in backend.items} == before_counts
    confirm_count(page, 4)
    assert 'Quantity differs' in page.inner_text('#binCountExpected')
    assert known['quantity'] == 3
    observation_before_rescan = copy.deepcopy(backend.count_observations[session_id])
    page.evaluate("handleBinCountScan('E92-KNOWN')")
    page.evaluate("handleBinCountScan('E92-KNOWN')")
    assert page.input_value('#binCountQty') == '4'
    assert backend.count_observations[session_id] == observation_before_rescan
    page.evaluate('clearBinCountSelection()')
    # Another browser sees the shared in-progress count, without device drafts.
    context = page.context.browser.new_context(viewport={'width': 800, 'height': 1280})
    context.route('**/auth/v1/**', backend.route)
    context.route('**/rest/v1/**', backend.route)
    context.route('**/storage/v1/**', backend.route)
    other = context.new_page()
    try:
        other.goto(base_url)
        other.wait_for_function('vehicleRegistryReady && portalAuth.ready')
        sign_in(other, 'staff')
        other.evaluate("openBinCount('E92-008')")
        other.wait_for_selector('#binCountScan')
        assert other.evaluate('binCount.session.id') == session_id
        assert 'Counted: 4' in other.inner_text('#binCountExpected')
        other.screenshot(path=str(output / 'shared-bin-count-fire.png'), full_page=True)
    finally:
        context.close()
    page.evaluate("handleBinCountScan('UNRECOGNIZED-COUNT-CODE')")
    page.locator('#binCountSaveObservation').click()
    page.wait_for_function('!binCount.busy && binCount.selection === null')
    assert 'Unknown barcode' in page.inner_text('#binCountUnexpected')
    approve_count(page)
    assert backend.count_sessions[session_id]['status'] == 'open'
    assert known['quantity'] == 3
    page.locator('#binCountUnexpected').get_by_role('button', name='Exclude from This Count').click()
    page.wait_for_function('!binCount.busy')
    # Membership and quantity changed elsewhere during the saved count.
    shifted = backend.item('E92-FLAGS')
    shifted['inventory_bin_id'] = known['inventory_bin_id']
    shifted['location'] = 'E92-008'
    known['quantity'] = 2
    observations_before = copy.deepcopy(backend.count_observations[session_id])
    approve_count(page)
    assert 'changed' in page.inner_text('#binCountStatus').lower()
    assert backend.count_observations[session_id] == observations_before
    assert known['quantity'] == 2
    page.locator('#binCountRebase').click()
    page.wait_for_function('!binCount.busy')
    assert 'Recount required' in page.inner_text('#binCountExpected')
    page.evaluate('(id)=>selectBinCountItem(id)', known['id'])
    assert page.input_value('#binCountQty') == ''
    confirm_count(page, 4)
    page.screenshot(path=str(output / 'review-bin-count-iphone.png'), full_page=True)
    events_before = len(backend.events)
    backend.lose_next_count_apply = True
    approve_count(page)
    page.wait_for_selector('#binCountRetry')
    assert known['quantity'] == 4
    request_id = backend.count_attempts[-1]['data']['p_request_id']
    assert len(backend.events) == events_before + 1
    page.locator('#binCountRetry').click()
    page.wait_for_function("!binCount.busy && binCount.session.status === 'applied'")
    assert backend.count_attempts[-1]['data']['p_request_id'] == request_id
    assert len(backend.events) == events_before + 1
    assert uncounted['quantity'] is None and zero['quantity'] == 0 and shifted['quantity'] == 6
    assert backend.events[-1]['actor_initials'] == 'QA'
    assert backend.count_sessions[session_id]['apply_result']['changed_count'] == 1
    assert 'inventory_count' not in page.evaluate('JSON.stringify(localStorage)')


def library_checks(page, backend, sign_in, output):
    page.evaluate('signOutPortal()')
    page.evaluate('openTeamLibrary()')
    page.wait_for_selector('#signIn.active')
    assert not backend.library_attempts
    # Direct API calls also fail without Staff authorization.
    for path, method in [('team_library_resources', 'GET'), ('rpc/inventory_count_start', 'POST'),
                         ('label_templates', 'GET')]:
        status = page.evaluate("async({path,method})=>{const r=await fetch(SUPABASE_URL+'/rest/v1/'+path,{method,headers:{apikey:SUPABASE_KEY,'Content-Type':'application/json'},...(method==='POST'?{body:'{}'}:{})});return r.status}", dict(path=path, method=method))
        assert status == 403
    sign_in(page, 'staff')
    page.wait_for_selector('#teamLibrary.active')
    page.wait_for_function('teamLibrary.ready && !teamLibrary.loading')
    page.locator('#teamLibraryWrap details.library-compose summary').click()
    page.fill('#libraryResourceTitle', 'Unsafe link rejected')
    page.select_option('#libraryResourceKind', 'link')
    page.fill('#libraryResourceLink', 'javascript:alert(1)')
    page.locator('#librarySaveResource').click()
    assert not backend.library_resources
    assert 'HTTPS' in page.inner_text('#libraryResourceSaveStatus')
    page.fill('#libraryResourceTitle', 'Cooling reference <guide>')
    page.fill('#libraryResourceDescription', '<img src=x onerror=alert(1)>')
    page.fill('#libraryResourceLink', 'https://example.com/reference')
    page.locator('#librarySaveResource').click()
    page.wait_for_function('teamLibrary.resources.length === 1 && !teamLibrary.busy')
    assert '<img src=x onerror=alert(1)>' in page.inner_text('#libraryResourcesList')
    assert page.locator('#libraryResourcesList img').count() == 0
    link = page.locator('#libraryResourcesList a.library-link')
    assert link.get_attribute('href') == 'https://example.com/reference'
    assert link.get_attribute('rel') == 'noopener noreferrer'
    page.locator('#teamLibraryWrap details.library-compose summary').click()
    page.fill('#libraryResourceTitle', 'Unsupported SVG rejected')
    page.locator('#libraryResourceFile').set_input_files({'name': 'bad.svg', 'mimeType': 'image/svg+xml', 'buffer': b'<svg xmlns="http://www.w3.org/2000/svg"/>'})
    page.locator('#librarySaveResource').click()
    assert len(backend.library_resources) == 1
    assert 'not accepted' in page.inner_text('#libraryResourceSaveStatus')
    page.fill('#libraryResourceTitle', 'Bin photo')
    page.locator('#libraryResourceFile').set_input_files({'name': 'crew-photo.png', 'mimeType': 'image/png', 'buffer': bytes.fromhex('89504e470d0a1a0a0000000d4948445200000001000000010804000000b51c0c020000000b4944415478da6364f80f00010501012718e3660000000049454e44ae426082')})
    backend.fail_next_library_upload = True
    page.locator('#librarySaveResource').click()
    page.wait_for_function("!teamLibrary.busy && document.getElementById('libraryResourceSaveStatus').textContent.includes('retained')")
    assert len(backend.library_resources) == 2
    pending_id = backend.library_resources[-1]['id']
    assert backend.library_resources[-1]['status'] == 'pending' and not backend.library_files
    page.locator('#librarySaveResource').click()
    page.wait_for_function('teamLibrary.resources.length === 2 && !teamLibrary.busy')
    resource = backend.library_resources[-1]
    assert len(backend.library_resources) == 2 and resource['id'] == pending_id
    assert resource['status'] == 'ready' and resource['mime_type'] == 'image/png'
    assert resource['storage_path'] in backend.library_files
    assert any(r['headers'].get('x-upsert') == 'false' for r in backend.library_attempts if '/storage/v1/' in r['path'])
    # Inspect the private signed download without opening a new tab.
    page.evaluate("() => {const click=HTMLAnchorElement.prototype.click;HTMLAnchorElement.prototype.click=function(){if(this.classList.contains('library-download-link'))return;return click.call(this);};}")
    backend.bad_library_signed_url = True
    page.evaluate('(id)=>libraryDownloadResource(id)', resource['id'])
    assert 'not recognized' in page.inner_text('#libraryStatus')
    assert not page.locator('[data-library-download="' + resource['id'] + '"] a').count()
    backend.bad_library_signed_url = False
    page.evaluate('(id)=>libraryDownloadResource(id)', resource['id'])
    download = page.locator('[data-library-download="' + resource['id'] + '"] a')
    assert '/storage/v1/object/sign/otr-team-library/' in download.get_attribute('href')
    page.locator('#libraryRecommendationsTab').click()
    page.locator('#teamLibraryWrap details.library-compose summary').click()
    page.fill('#libraryPostTitle', 'Recommended torque reference')
    page.fill('#libraryPostBody', 'Keep the approved specifications with each chassis.')
    backend.lose_next_library_insert = True
    page.locator('#librarySavePost').click()
    page.wait_for_function("!teamLibrary.busy && document.getElementById('libraryPostSaveStatus').textContent.includes('Retry')")
    assert len(backend.library_posts) == 1
    post_id = backend.library_posts[0]['id']
    page.locator('#librarySavePost').click()
    page.wait_for_function('teamLibrary.posts.length === 1 && !teamLibrary.busy')
    assert len(backend.library_posts) == 1 and backend.library_posts[0]['id'] == post_id
    page.locator('#libraryPostsList').get_by_role('button', name='Open Discussion →').click()
    page.wait_for_selector('#libraryCommentBody')
    page.fill('#libraryCommentBody', 'Agreed <script>not executable</script>')
    page.locator('#librarySaveComment').click()
    page.wait_for_function('teamLibrary.comments.length === 1 && !teamLibrary.busy')
    assert '<script>not executable</script>' in page.inner_text('#libraryComments')
    assert page.locator('#libraryComments script').count() == 0
    page.locator('#libraryComments').get_by_role('button', name='Reply', exact=True).click()
    page.fill('#libraryCommentBody', 'We can add the brake reference next.')
    page.locator('#librarySaveComment').click()
    page.wait_for_function('teamLibrary.comments.length === 2 && !teamLibrary.busy')
    assert backend.library_comments[1]['parent_id'] == backend.library_comments[0]['id']
    for width, height, label in [(390, 844, 'iphone'), (800, 1280, 'fire')]:
        page.set_viewport_size({'width': width, 'height': height})
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
        page.screenshot(path=str(output / ('team-library-' + label + '.png')), full_page=True)
    # A stale editor cannot overwrite a newer change made by another device.
    page.get_by_role('button', name='Edit Recommendation', exact=True).click()
    page.fill('#libraryEditTitle', 'Stale editor title')
    backend.library_posts[0]['title'] = 'Newer title from another device'
    backend.library_posts[0]['revision'] += 1
    page.get_by_role('button', name='Save Changes', exact=True).click()
    page.wait_for_function("!teamLibrary.busy && document.getElementById('libraryEditStatus').textContent.includes('changed')")
    assert backend.library_posts[0]['title'] == 'Newer title from another device'
    page.evaluate("showScreen('home')")
    backend.auth_roles['staff'] = 'public'
    page.evaluate('refreshPortalAccess(portalAuth.session)')
    assert page.evaluate('portalAuth.role') == 'public'
    assert page.evaluate('teamLibrary.resources.length + teamLibrary.posts.length + teamLibrary.comments.length') == 0
    assert page.evaluate('binCount.session === null && labelTemplatesState.rows.length === 0')
    assert not page.locator('#teamLibraryWrap').inner_text()
    backend.auth_roles['staff'] = 'staff'
    page.evaluate('refreshPortalAccess(portalAuth.session)')
    page.evaluate('signOutPortal()')
    assert page.evaluate('teamLibrary.resources.length + teamLibrary.posts.length + teamLibrary.comments.length') == 0
    assert not page.locator('#teamLibraryWrap').inner_text()
    assert 'Bin photo' not in page.evaluate('JSON.stringify(localStorage) + JSON.stringify(sessionStorage)')


def add_bin_location_checks(page, backend, output):
    before_bins = copy.deepcopy(backend.bins)
    before_writes = len(backend.writes)
    by_code = {row['bin_code']: row for row in backend.bins}
    page.evaluate('openAddInventory()')
    page.wait_for_selector('#inventoryAdd.active')
    page.select_option('#addPlatform', 'E92')
    page.select_option('#addBinId', by_code['E92-019']['id'])
    assert page.input_value('#addLocation') == 'E92-B'
    assert page.input_value('#addStockCategory') == 'Mobile'
    # Cart A bins remain selectable while the form currently shows Cart B.
    page.select_option('#addBinId', by_code['E92-018-A']['id'])
    assert page.input_value('#addLocation') == 'E92-A'
    assert page.locator('#addLocation').is_disabled()
    page.select_option('#addBinId','')
    assert page.locator('#addLocation').is_enabled()
    page.select_option('#addLocation', 'E92-B')
    assert page.input_value('#addBinId') == ''
    page.select_option('#addLocation', 'Backstock')
    page.select_option('#addBinId', by_code['E92-019']['id'])
    assert page.input_value('#addLocation') == 'E92-B'
    assert page.input_value('#addStockCategory') == 'Mobile'
    # Reopening creation reloads a cart change made by another crew member.
    by_code['E92-019']['cart_location'] = 'A'
    page.evaluate('openAddInventory()')
    page.wait_for_selector('#inventoryAdd.active')
    page.select_option('#addBinId', by_code['E92-019']['id'])
    assert page.input_value('#addLocation') == 'E92-A'
    by_code['E92-019']['cart_location'] = 'B'
    page.select_option('#addPlatform', 'F22')
    page.select_option('#addBinId', by_code['F22-001']['id'])
    assert page.input_value('#addLocation') == 'Unassigned'
    page.select_option('#addStockCategory', 'Backstock')
    assert page.input_value('#addLocation') == 'Backstock'
    assert page.input_value('#addBinId') == by_code['F22-001']['id']
    page.select_option('#addStockCategory', 'Mobile')
    page.select_option('#addBinId', by_code['F22-000']['id'])
    page.select_option('#addLocation', 'F22-A')
    page.select_option('#addLocation', 'F22-B')
    assert page.input_value('#addBinId') == by_code['F22-000']['id']
    assert page.input_value('#addLocation') == 'F22-B'
    assert all(not option.startswith(by_code['E92-019']['id']) for option in page.locator('#addBinId option').evaluate_all('nodes=>nodes.map(n=>n.value)'))
    assert backend.bins == before_bins and len(backend.writes) == before_writes
    # Saving and Add Another retain the chosen bin rather than the entry bin.
    page.evaluate("openAddInventoryInBin('F30-001')")
    page.wait_for_selector('#inventoryAdd.active')
    page.select_option('#addBinId', by_code['F30-002']['id'])
    assert page.input_value('#addLocation') == 'F30-B'
    page.fill('#addItemName', 'Bin-location follow test part')
    page.fill('#addQty', '1')
    page.select_option('#addCondition', 'Used')
    page.fill('#addInitials', 'qa')
    for width, height, label in [(390, 844, 'iphone'), (800, 1280, 'fire')]:
        page.set_viewport_size({'width': width, 'height': height})
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.screenshot(path=str(output / ('add-bin-location-' + label + '.png')), full_page=True)
    page.set_viewport_size({'width': 390, 'height': 844})
    page.evaluate('addInventoryItem()')
    page.wait_for_selector('#inventoryDetail.active')
    saved = next(row for row in backend.items if row['item_name'] == 'Bin-location follow test part')
    assert saved['inventory_bin_id'] == by_code['F30-002']['id']
    assert saved['location'] == 'F30-002' and saved['stock_category'] == 'Mobile'
    assert saved.get('cart_code') is None
    page.locator('#addAnotherPartButton').click()
    page.wait_for_selector('#inventoryAdd.active')
    assert page.input_value('#addBinId') == by_code['F30-002']['id']
    assert page.input_value('#addLocation') == 'F30-B'
    assert page.input_value('#addItemName') == ''
    assert backend.bins == before_bins


def run_upgrade_checks(browser, base_url, backend_class, sign_in, assert_label_pdf, assert_handlers, output):
    backend = backend_class()
    context = browser.new_context(viewport={'width': 390, 'height': 844})
    page = context.new_page()
    page.set_default_timeout(15000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('dialog', lambda dialog: dialog.accept())
    context.route('**/auth/v1/**', backend.route)
    context.route('**/rest/v1/**', backend.route)
    context.route('**/storage/v1/**', backend.route)
    try:
        page.goto(base_url)
        page.wait_for_function('vehicleRegistryReady && portalAuth.ready')
        barcode_checks(page, backend, sign_in)
        direct_quantity_checks(page, backend, sign_in)
        template_checks(page, backend, sign_in, assert_label_pdf)
        add_bin_location_checks(page, backend, output)
        barcode_creation_checks(page, backend, assert_label_pdf, output)
        fast_move_checks(page, backend)
        reconciliation_checks(page, backend, sign_in, base_url, output)
        library_checks(page, backend, sign_in, output)
        assert_handlers(page)
        assert not errors, errors
        assert not backend.errors, backend.errors
        return dict(barcode_scan_create_and_camera_cleanup='PASS', shared_label_templates_and_copies='PASS',
                    printed_part_qr_203dpi='PASS', direct_quantity_corrections_and_conflicts='PASS',
                    fast_move_source_and_destination='PASS', shared_bin_reconciliation_and_retries='PASS',
                    private_team_library_and_discussions='PASS', add_bin_location_follows_selection='PASS')
    finally:
        context.close()
