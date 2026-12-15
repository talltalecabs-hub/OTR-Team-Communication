"""Entry, list counting and ordering UX against isolated shared-backend fixtures."""
import copy
import uuid


def run_entry_organization_checks(browser, base_url, backend_class, sign_in, assert_handlers, output):
    backend=backend_class();backend.profile_support=True
    shop=backend.item('SHOP-01');shop.update(item_name='Shop hose <kit> & stock',part_number='SHOP-42',reorder_flag=True)
    unknown=backend.item('E92-UNKNOWN');unknown['reorder_flag']=True
    unbinned=copy.deepcopy(backend.item('F30-LOOSE-A'));unbinned.update(id=str(uuid.uuid4()),inventory_code='NO-BIN-CART-FIXTURE',inventory_bin_id=None,cart_code='F30-B',location='F30-B',item_name='Unbinned cart fixture');backend.items.append(unbinned)
    bins={b['bin_code']:b for b in backend.bins};bins['E92-019']['name']='Exhaust & pipes <kit>'
    context=browser.new_context(viewport={'width':390,'height':844})
    page=context.new_page();errors=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('dialog',lambda dialog:dialog.accept())
    for pattern in ['**/auth/v1/**','**/rest/v1/**','**/storage/v1/**']:context.route(pattern,backend.route)
    try:
        page.goto(base_url);page.wait_for_function('portalAuth.ready && vehicleRegistryReady')
        page.evaluate('openInventoryOrdering()');page.wait_for_selector('#signIn.active')
        assert not page.locator('#inventoryOrdering.active').count()
        sign_in(page,'admin');page.wait_for_selector('#inventoryOrdering.active')
        page.wait_for_function('inventoryOrdering.ready')
        before=copy.deepcopy(backend.items);writes=len(backend.writes)
        assert 'Empty coolant gasket lot' in page.inner_text('#inventoryOrderingResults')
        assert 'Uncounted' in page.inner_text('#inventoryOrderingResults')
        assert page.locator('#inventoryOrderingResults kit').count()==0
        page.select_option('#inventoryOrderingCategory','Backstock')
        assert page.locator('#inventoryOrderingResults .ordering-item').count()==1
        assert 'Shop hose <kit> & stock' in page.inner_text('#inventoryOrderingResults')
        page.evaluate("Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async text=>{window.__orderingCopy=text}}})")
        page.locator('#inventoryOrderingCopyButton').click()
        page.wait_for_function("document.getElementById('inventoryOrderingStatus').textContent.includes('copied')")
        assert 'SHOP-42' in page.evaluate('window.__orderingCopy') and 'Empty coolant gasket' not in page.evaluate('window.__orderingCopy')
        page.evaluate("()=>{navigator.clipboard.writeText=async()=>{throw new Error('Clipboard denied')}}")
        page.locator('#inventoryOrderingCopyButton').click()
        assert page.locator('#inventoryOrderingCopy').is_visible()
        assert 'Qty on hand: 8 pcs' in page.input_value('#inventoryOrderingCopy')
        page.select_option('#inventoryOrderingCategory','Mobile');page.select_option('#inventoryOrderingChassis','F30')
        assert not page.locator('#inventoryOrderingCopy').is_visible()
        assert page.locator('#inventoryOrderingResults .ordering-item').count()==0
        assert backend.items==before and len(backend.writes)==writes

        # Entry is short by default; optional data remains available and preserved.
        page.evaluate('openAddInventory()');page.wait_for_selector('#inventoryAdd.active')
        assert not page.locator('#inventoryMoreDetails').evaluate('node=>node.open')
        assert not page.locator('#addPartNumber').is_visible()
        for field in ['addItemName','addQty','addCondition','addStockCategory','addPlatform','addBinId','addPartNotes']:
            assert page.locator('#'+field).is_visible(),field
        page.fill('#addItemName','Entry organization boot');page.fill('#addQty','4');page.select_option('#addCondition','Mixed')
        page.select_option('#addPlatform','E92');page.select_option('#addBinId',bins['E92-019']['id'])
        assert page.locator('#addBinId option:checked').inner_text()=='E92-019 — Exhaust & pipes <kit>'
        assert page.input_value('#addLocation')=='E92-B' and page.locator('#addLocation').is_disabled()
        assert page.locator('#addBinId kit').count()==0
        page.select_option('#addBinId',bins['E92-018-A']['id']);assert page.input_value('#addLocation')=='E92-A'
        page.select_option('#addBinId',bins['E92-019']['id'])
        page.locator('#addCompatibleChassis input[value="F22"]').check();page.fill('#addPartNotes','Crew note stays')
        page.locator('#inventoryMoreDetails summary').click()
        page.fill('#addCategory','Cooling');page.fill('#addPartNumber','LOT-900')
        page.select_option('#addAssignment','Specific Vehicle');page.fill('#addAssignedVehicle','Phoenix #69x');page.fill('#addNotes','Race spares')
        page.locator('#inventoryMoreDetails summary').click()
        page.locator('#inventoryAddSave').click();page.wait_for_selector('#inventoryDetail.active')
        item=next(i for i in backend.items if i['item_name']=='Entry organization boot')
        assert item['quantity']==4 and item['part_number']=='LOT-900' and item['notes']=='Crew note stays' and item['use_case']=='Race spares'
        assert item['inventory_bin_id']==bins['E92-019']['id'] and set(item['compatibility'])=={'E92','F22'}
        page.evaluate('openInventoryItemManagement()');page.locator('#inventoryManagementEditPart').click();page.wait_for_selector('#inventoryAdd.active')
        assert not page.locator('#inventoryMoreDetails').evaluate('node=>node.open')
        assert page.input_value('#addPartNumber')=='LOT-900' and page.input_value('#addNotes')=='Race spares'
        saved=copy.deepcopy(item);page.fill('#addItemName','Entry organization boot corrected')
        for width,height,label in [(390,844,'iphone'),(800,1280,'fire')]:
            page.set_viewport_size({'width':width,'height':height});assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.screenshot(path=str(output/('entry-organization-'+label+'.png')),full_page=True)
        page.locator('#inventoryAddSave').click();page.wait_for_selector('#inventoryItemManagement.active')
        for key,value in saved.items():
            if key not in ['item_name','updated_at']:assert item[key]==value,key
        page.evaluate('openInventoryVerify()');page.wait_for_selector('#inventoryEdit.active')
        page.select_option('#invBinId',bins['E92-018-A']['id']);assert page.input_value('#invLocation')=='E92-A' and page.locator('#invLocation').is_disabled()
        page.select_option('#invBinId',bins['E92-019']['id']);assert page.input_value('#invLocation')=='E92-B'
        assert page.locator('#invBinId option:checked').inner_text()=='E92-019 — Exhaust & pipes <kit>'

        page.evaluate("openInventoryDetail('NO-BIN-CART-FIXTURE');openInventoryVerify()")
        assert page.input_value('#invLocation')=='F30-B' and page.locator('#invLocation').is_enabled()
        page.evaluate('openInventoryItemManagement()');page.locator('#inventoryManagementEditPart').click();page.wait_for_selector('#inventoryAdd.active')
        assert page.input_value('#addLocation')=='F30-B' and page.locator('#addLocation').is_enabled()
        page.locator('#inventoryAddBack').click();page.wait_for_selector('#inventoryItemManagement.active')

        # Lists work before labels exist. Observations alone never modify stock.
        known=backend.item('E92-KNOWN');not_counted=backend.item('E92-FLAGS')
        not_counted.update(inventory_bin_id=bins['E92-008']['id'],location='E92-008')
        page.evaluate('loadInventory()');page.evaluate("openBinCount('E92-008')")
        page.wait_for_selector('#binCountStart');page.locator('#binCountStart').click()
        page.wait_for_selector('#binCountList')
        assert page.locator('#binCountList').get_attribute('aria-pressed')=='true'
        known_row=page.locator('#binCountExpected .count-row').filter(has=page.locator('strong',has_text='Coolant temperature sensor'))
        known_row.get_by_role('button',name='Count Is Right',exact=True).click();page.wait_for_function('!binCount.busy')
        assert known['quantity']==3 and known['verification_status']=='Imported'
        unknown_row=page.locator('#binCountExpected .count-row').filter(has=page.locator('strong',has_text='Uncounted hardware'))
        assert unknown_row.get_by_role('button',name='Count Is Right',exact=True).count()==0
        unknown_row.get_by_role('button',name='Enter Count',exact=True).click()
        assert page.input_value('#binCountQty')==''
        page.fill('#binCountQty','0');page.locator('#binCountSaveObservation').click();page.wait_for_function('!binCount.busy && binCount.selection===null')
        assert unknown['quantity'] is None
        session_id=page.evaluate('binCount.session.id')
        assert len(backend.count_observations[session_id])==2
        assert not page.locator('#binCountInitials').is_visible()
        for width,height,label in [(390,844,'iphone'),(800,1280,'fire')]:
            page.set_viewport_size({'width':width,'height':height});assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
            page.screenshot(path=str(output/('list-count-'+label+'.png')),full_page=True)
        page.check('#binCountReviewConfirmed');page.locator('#binCountApply').click();page.wait_for_function("binCount.session.status==='applied'")
        assert known['quantity']==3 and known['verification_status']=='Verified' and known['verified_by']=='NPH'
        assert unknown['quantity']==0 and unknown['reorder_flag'] and unknown['verification_status']=='Verified'
        assert not_counted['quantity']==6 and not_counted['verification_status']=='Imported' and not_counted['quantity_unit']=='sets'
        assert backend.count_sessions[session_id]['apply_result']['changed_count']==1
        assert backend.count_sessions[session_id]['apply_result']['verified_count']==2
        page.evaluate("openBinDetail('E92-008')")
        assert 'Uncounted hardware' not in page.inner_text('#binContents') and 'Empty coolant gasket lot' not in page.inner_text('#binContents')
        assert 'Coolant temperature sensor' in page.inner_text('#binContents')
        assert backend.find_item(unknown['id']) is unknown
        page.evaluate("openAssignPartToBin('E92-008')")
        assert 'Uncounted hardware' not in page.inner_text('#assignPartMatches') and 'Empty coolant gasket lot' not in page.inner_text('#assignPartMatches')
        # Consumption leaves remaining stock visible and flags it for replenishment.
        page.evaluate("openInventoryDetail('E92-KNOWN')");page.evaluate('openUsePart()');page.wait_for_selector('#inventoryUsePart.active')
        page.select_option('#usePartVehicle','E92-HULK');page.locator('#usePartFinish').click();page.wait_for_selector('#inventoryUseSuccess.active')
        assert known['quantity']==2 and known['reorder_flag']
        page.evaluate("openBinDetail('E92-008')");assert 'Coolant temperature sensor' in page.inner_text('#binContents')
        page.evaluate('openInventoryOrdering()');page.wait_for_function('inventoryOrdering.ready')
        page.select_option('#inventoryOrderingCategory','ALL');page.select_option('#inventoryOrderingChassis','E92')
        assert 'Uncounted hardware' in page.inner_text('#inventoryOrderingResults') and 'Coolant temperature sensor' in page.inner_text('#inventoryOrderingResults')
        # Empty records remain valid matching targets when stock is received again.
        page.evaluate("openAddInventoryInBin('E92-008')");page.wait_for_selector('#inventoryAdd.active')
        page.fill('#addItemName','Uncounted hardware');page.fill('#addQty','1');page.select_option('#addCondition','Used')
        page.locator('#inventoryAddSave').click();page.wait_for_selector('#inventoryIntakeReview.active')
        page.select_option('#intakeExistingItem',unknown['id']);page.select_option('#intakeMode','add');page.locator('#intakeConfirm').click();page.wait_for_selector('#inventoryDetail.active')
        assert unknown['quantity']==1 and unknown['inventory_code']=='E92-UNKNOWN' and unknown['reorder_flag']
        page.evaluate("openBinDetail('E92-008')");assert 'Uncounted hardware' in page.inner_text('#binContents')
        page.evaluate('signOutPortal()');page.wait_for_function('!portalAuth.busy')
        assert page.inner_text('#inventoryOrderingResults')=='' and page.input_value('#inventoryOrderingCopy')==''
        page.evaluate("renderPortalScreen('inventoryOrdering')");page.wait_for_selector('#signIn.active')
        assert_handlers(page);assert not errors,errors;assert not backend.errors,backend.errors
        return dict(bin_first_named_placement='PASS',compact_entry_and_preserved_details='PASS',shared_list_count_and_verification='PASS',zero_stock_hidden_and_restorable='PASS',automatic_reorder_and_ordering_copy='PASS')
    finally:context.close()
