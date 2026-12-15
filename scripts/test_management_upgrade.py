"""Intercepted browser fixtures for same-record management and account initials.

Authorization and database atomicity are tested against actual PostgreSQL in
 test_inventory_management.mjs. No production requests are made here.
"""
import copy
import json
from datetime import datetime, timezone
from urllib.parse import urlsplit


class ManagementBackendMixin:
    def __init__(self):
        super().__init__()
        self.profile_support = False
        self.account_profiles = {'admin': 'NPH', 'staff': None, 'unassigned': None}
        self.management_requests = {}
        self.lose_next_management_response = False
        self.current_event_user = None
        self.hold_next_inventory_read = False
        self.held_inventory_read = None
        for item in self.items:
            if item.get("quantity")==0 and item.get("status") not in ["Archived","Merged"]:item["reorder_flag"]=True

    def auth_user(self, who):
        user = super().auth_user(who)
        if self.profile_support:
            user['user_metadata'] = {'otr_initials': self.account_profiles.get(who)}
        return user

    def auth_route(self, route):
        request = route.request
        if self.profile_support and request.method == 'PUT' and urlsplit(request.url).path.endswith('/user') and 'data' in (request.post_data_json or {}):
            _, who = self.api_role(request)
            if not who:
                self.upgrade_reply(route, {'message': 'Sign in'}, 401)
                return
            self.account_profiles[who] = request.post_data_json['data'].get('otr_initials')
            self.upgrade_reply(route, self.auth_user(who))
            return
        return super().auth_route(route)

    def authorize_api(self, route):
        request = route.request
        if self.profile_support and request.method != 'OPTIONS' and urlsplit(request.url).path.endswith('/rpc/portal_access'):
            role, who = self.api_role(request)
            self.upgrade_reply(route, dict(role=role, user_id=self.auth_user(who)['id'] if who else None,
                                         password_change_required=who in self.auth_password_required,
                                         initials=self.account_profiles.get(who)))
            return False
        return super().authorize_api(route)

    def actor(self, request, data):
        actor = super().actor(request, data)
        _, who = self.api_role(request)
        self.current_event_user = self.auth_user(who)['id'] if who else None
        return self.account_profiles.get(who) or actor if self.profile_support else actor

    def event(self, *args, **kwargs):
        after = args[3] if len(args) > 3 else kwargs.get('after')
        if after is not None:
            if after.get('status') not in ['Archived','Merged'] and (after.get('quantity')==0 or args and args[0]=='use_part'):after['reorder_flag']=True
            after['updated_at'] = datetime.now(timezone.utc).isoformat()
        event = super().event(*args, **kwargs)
        event['actor_user_id'] = self.current_event_user
        return event

    def release_inventory_read(self):
        route=self.held_inventory_read
        self.held_inventory_read=None
        return super().route(route)

    def route(self, route):
        if self.hold_next_inventory_read and route.request.method=='GET' and urlsplit(route.request.url).path.endswith('/inventory_items'):
            self.hold_next_inventory_read=False
            self.held_inventory_read=route
            return
        path = urlsplit(route.request.url).path.rsplit('/', 1)[-1]
        if path not in ['manage_inventory_part', 'create_or_reuse_inventory_bin']:
            return super().route(route)
        if route.request.method == 'OPTIONS':
            self.upgrade_reply(route, {})
            return
        if not self.authorize_api(route):
            return
        data = route.request.post_data_json
        actor = self.actor(route.request, data)
        self.attempts.append(dict(path='rpc/' + path, method='POST', data=copy.deepcopy(data), headers=dict(route.request.headers)))
        request_id = data['p_request_id']
        if request_id in self.management_requests:
            prior, result = self.management_requests[request_id]
            if prior != data:
                self.upgrade_reply(route, {'message': 'Different request'}, 409)
            else:
                self.upgrade_reply(route, result)
            return
        if path == 'manage_inventory_part':
            item = self.find_item(data['p_item_id'])
            if item.get('updated_at') != data['p_expected_updated_at']:
                self.upgrade_reply(route, {'message': 'This part changed. Reopen it.'}, 409)
                return
            before = copy.deepcopy(item)
            operation = data['p_operation']
            if operation == 'edit_part':
                item.update(copy.deepcopy(data['p_patch']))
                if 'quantity' in data['p_patch']:
                    item['status'] = 'In Stock' if item['quantity'] else 'Out of Stock'
            else:
                item.update(status='Archived' if operation == 'delete_part' else 'In Stock' if item['quantity'] else 'Out of Stock',
                            inventory_bin_id=None, cart_code=None,
                            location='Backstock' if item['stock_category'] == 'Backstock' else 'Unassigned')
            event = self.event(self.classify(before, item), actor, before, item, request_id=request_id)
            event['operation_data'] = {'type': operation}
            result = item
        else:
            payload = copy.deepcopy(data['p_bin'])
            result = next((b for b in self.bins if b['bin_code'] == payload['bin_code']), None)
            if result and result['status'] != 'Archived':
                self.upgrade_reply(route, {'message': 'Bin already active'}, 409)
                return
            before = copy.deepcopy(result)
            if result:
                old_id, qr = result['id'], result.get('qr_value')
                result.update(payload, id=old_id, qr_value=qr, status='Active')
            else:
                result = dict(payload, id=request_id, status='Active')
                self.bins.append(result)
            if result.get('parent_bin_id'):
                parent = next(b for b in self.bins if b['id'] == result['parent_bin_id'])
                result['cart_location'] = parent.get('cart_location')
            self.event('bin_updated' if before else 'bin_created', actor, before, result, request_id=request_id)
        self.management_requests[request_id] = (copy.deepcopy(data), copy.deepcopy(result))
        self.writes.append(self.attempts[-1])
        if self.lose_next_management_response or path == 'create_or_reuse_inventory_bin' and self.lose_next_bin_response:
            self.lose_next_management_response = self.lose_next_bin_response = False
            route.abort('connectionreset')
            return
        self.upgrade_reply(route, result)


def run_management_checks(browser, base_url, backend_class, sign_in, assert_handlers, output):
    backend = backend_class()
    backend.profile_support = True
    context = browser.new_context(viewport={'width': 390, 'height': 844})
    page = context.new_page()
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('dialog', lambda dialog: dialog.accept())
    context.route('**/auth/v1/**', backend.route)
    context.route('**/rest/v1/**', backend.route)
    context.route('**/storage/v1/**', backend.route)
    try:
        page.goto(base_url)
        page.wait_for_function('vehicleRegistryReady && portalAuth.ready')
        page.evaluate("browseInventory('E92')")
        page.evaluate("openInventoryDetail('E92-FLAGS')")
        page.get_by_role('button', name='Inventory Management', exact=True).click()
        page.wait_for_selector('#signIn.active')
        sign_in(page, 'admin')
        page.wait_for_selector('#inventoryItemManagement.active')
        assert page.evaluate('portalAccountInitials()') == 'NPH'
        assert not page.locator('#inventoryActionInitials').is_visible()
        backend.hold_next_inventory_read=True
        page.evaluate('void openEditInventoryPart()')
        page.wait_for_timeout(100)
        assert backend.held_inventory_read is not None
        page.evaluate("showScreen('home')")
        backend.release_inventory_read()
        page.wait_for_timeout(100)
        assert page.locator('#home.active').count()==1
        page.evaluate("openInventoryDetail('E92-FLAGS');openInventoryItemManagement()")
        before = copy.deepcopy(backend.item('E92-FLAGS'))
        page.locator('#inventoryManagementEditPart').click()
        page.wait_for_selector('#inventoryAdd.active')
        assert page.input_value('#addItemName') == before['item_name']
        assert page.input_value('#addQty') == str(before['quantity'])
        assert not page.locator('#addInitials').is_visible()
        for width, height, label in [(390, 844, 'iphone'), (800, 1280, 'fire')]:
            page.set_viewport_size({'width': width, 'height': height})
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.screenshot(path=str(output / ('edit-part-' + label + '.png')), full_page=True)
        page.fill('#addItemName', 'Corrected rear seal <kit>')
        backend.lose_next_management_response = True
        page.locator('#inventoryAddSave').click()
        page.wait_for_function("document.getElementById('inventoryPartEditStatus').textContent.includes('Retry')")
        assert backend.item('E92-FLAGS')['item_name'] == 'Corrected rear seal <kit>'
        assert page.locator('#addItemName').is_disabled()
        events = len(backend.events)
        page.locator('#inventoryAddSave').click()
        page.wait_for_selector('#inventoryItemManagement.active')
        assert len(backend.events) == events
        for key, value in before.items():
            if key not in ['item_name', 'updated_at']:
                assert backend.item('E92-FLAGS')[key] == value, key
        assert backend.events[-1]['actor_initials'] == 'NPH'
        assert backend.events[-1]['actor_user_id'] == backend.auth_user('admin')['id']
        page.evaluate('openInventoryEventHistory()')
        page.wait_for_selector('#inventoryEventList .inventory-activity-name')
        assert page.locator('#inventoryEventList .inventory-activity-name').first.inner_text() == 'Corrected rear seal <kit>'
        assert page.locator('#inventoryEventList kit').count() == 0
        # A stale edit cannot overwrite a concurrent count change.
        page.evaluate("openInventoryDetail('E92-FLAGS')")
        page.evaluate('openInventoryItemManagement()')
        page.locator('#inventoryManagementEditPart').click()
        page.wait_for_selector('#inventoryAdd.active')
        page.fill('#addItemName', 'Stale correction')
        backend.item('E92-FLAGS')['updated_at'] = '2027-01-01T00:00:00Z'
        page.locator('#inventoryAddSave').click()
        page.wait_for_function("document.getElementById('inventoryPartEditStatus').textContent.includes('changed')")
        assert backend.item('E92-FLAGS')['item_name'] == 'Corrected rear seal <kit>'
        page.locator('#inventoryAddBack').click()
        page.wait_for_selector('#inventoryItemManagement.active')
        page.evaluate('loadInventory()')
        page.evaluate("currentInventoryItem=findInventoryItem('E92-FLAGS');openInventoryItemManagement('replace')")
        # Delete excludes active stock; scans still retain its identity for restoration.
        page.locator('#inventoryManagementDeletePart').click()
        page.wait_for_function("currentInventoryItem.status==='Archived'")
        archived = backend.item('E92-FLAGS')
        assert archived['quantity'] == before['quantity'] and archived['inventory_bin_id'] is None
        page.evaluate("browseInventory('E92')")
        assert 'Corrected rear seal' not in page.inner_text('#inventoryResults')
        page.evaluate("openInventoryDetail('E92-FLAGS')")
        assert page.get_by_role('button', name='Use Part', exact=True).count() == 0
        assert 'deleted' in page.inner_text('#inventoryDetailWrap')
        page.evaluate('openInventoryItemManagement()')
        page.get_by_role('button', name='Restore Part', exact=True).click()
        page.wait_for_selector('#inventoryManagementEditPart')
        assert backend.item('E92-FLAGS')['location'] == 'Unassigned'
        # Incoming condition is visible and different conditions cannot merge.
        page.evaluate('openAddInventory()')
        page.wait_for_selector('#inventoryAdd.active')
        page.fill('#addItemName', 'Corrected rear seal <kit>')
        page.fill('#addQty', '2')
        page.select_option('#addCondition', 'Used')
        page.locator('#inventoryAddSave').click()
        page.wait_for_selector('#inventoryIntakeReview.active')
        assert 'Incoming condition: Used' in page.inner_text('#inventoryIntakeReviewWrap')
        page.select_option('#intakeExistingItem', archived['id'])
        page.select_option('#intakeMode', 'add')
        assert page.locator('#intakeConfirm').is_disabled()
        assert 'cannot be combined' in page.inner_text('#intakeChoicePreview')
        page.select_option('#intakeMode', 'replace')
        assert page.locator('#intakeConfirm').is_disabled()
        assert backend.item('E92-FLAGS')['quantity'] == before['quantity']
        page.select_option('#intakeMode', 'separate')
        page.locator('#intakeConfirm').click()
        page.wait_for_selector('#inventoryDetail.active')
        matches = [i for i in backend.items if i['item_name'] == 'Corrected rear seal <kit>']
        assert {i['condition'] for i in matches} == {'New', 'Used'}
        # Reusing a deleted bin restores its row only; old contents stay backstock.
        old_bin = next(b for b in backend.bins if b['bin_code'] == 'F22-001')
        old_item = backend.item('F22-SENSOR')
        old_item.update(stock_category='Backstock', inventory_bin_id=None, cart_code=None, location='Backstock')
        old_bin['status'] = 'Archived'
        page.evaluate('openCreateBin()')
        page.select_option('#binMake', 'BMW');page.select_option('#binModel', 'F22')
        assert page.input_value('#binCodePreview') == 'F22-001'
        page.select_option('#binSystem', 'Cooling');page.select_option('#binCartLocation', 'B')
        page.get_by_role('button', name='Create Bin', exact=True).click()
        page.wait_for_selector('#binDetail.active')
        assert page.evaluate('currentInventoryBin.id') == old_bin['id']
        assert old_bin['status'] == 'Active' and old_bin['cart_location'] == 'B'
        assert old_item['inventory_bin_id'] is None and old_item['stock_category'] == 'Backstock'
        # Future staff set initials once, then resume their intended protected action.
        page.evaluate('signOutPortal()');page.wait_for_function('!portalAuth.busy')
        page.evaluate("openAddInventoryInBin('F30-002')")
        sign_in(page, 'staff')
        page.wait_for_selector('#accountInitials.active')
        page.fill('#accountInitialsValue', ' jl ')
        page.locator('#accountInitialsSave').click()
        page.wait_for_selector('#inventoryAdd.active')
        assert page.input_value('#addBinId') == next(b['id'] for b in backend.bins if b['bin_code'] == 'F30-002')
        assert backend.account_profiles['staff'] == 'JL'
        assert not page.locator('#addInitials').is_visible()
        page.evaluate('openInventoryAssistant()')
        page.evaluate('openAddInventory()');page.wait_for_selector('#inventoryAdd.active')
        assert not page.locator('#accountInitials.active').count()
        # Logged-out Use Part still asks for initials and retains the public flow.
        page.evaluate('signOutPortal()');page.wait_for_function('!portalAuth.busy')
        page.evaluate("browseInventory('E92')")
        page.evaluate("openInventoryDetail('E92-KNOWN')")
        page.evaluate('openUsePart()');page.wait_for_selector('#inventoryUsePart.active')
        assert page.locator('#usePartInitials').is_visible()
        assert page.input_value('#usePartInitials') == ''
        assert_handlers(page)
        assert not errors, errors
        assert not backend.errors, backend.errors
        return dict(management_edit_delete_restore_reuse='PASS', condition_distinct_stock='PASS', account_initials_and_return_destination='PASS')
    finally:
        context.close()
