import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function harness(options = {}) {
  const storage = new Map();
  const notices = [];
  const doc = { addEventListener() {}, getElementById: () => null };
  const window = { __keepDashboard:options.keepDashboard, location: { hostname: 'localhost', origin: 'https://test.example', pathname: '/admin' },scrollTo(){} };
  const source = readFileSync(new URL('../common/completion.js', import.meta.url), 'utf8') + "\n" + readFileSync(new URL('../app.js', import.meta.url), 'utf8').replace(/\}\)\(\);\s*$/, `
    window.__test = { restoreStaffSession, closeBookingDetail, loadStaffDashboard, detectNightsBridgeColumns, detectGuestSheetColumns, resolveImportStay, extractImportNameParts, applyLinkedGuestSheet, renderNightsBridgeMappingPreview, renderGuestSheetMappingPreview, processNightsBridgeImport, State, DataStore, namePartsForResponse, splitImportFullName, downloadCSV, downloadMultiSheetExcel, travelInformation, sortBookingsForDashboard, normalizeBookingStage, bookingStageBadge, updateEmailPreview, paymentDates, provisionalPaymentSchedule, kishindoToday, buildOperationsSummary, operationsSummaryMarkup, renderRoomingDetailCards, renderBookingOutstanding, syncStaffOccupancy, scheduleGuestAutosave, runGuestAutosave, buildImportRoster, resetGuestFormFields, syncInterestChoices, syncSelfDriveField, fillImportField, fillMissingStay, generatePin, suitePinInventory, allocateSuitePins, duplicateSuitePinGroups, buildFullExport, createFullExportWorkbook, downloadJSON };
    if (!window.__keepDashboard) loadStaffDashboard = async () => { State.staffBookings = await DataStore.getBookings(); };
    closeNightsBridgeModal = () => {};
  })();`);
  vm.runInNewContext(source, {window, document: doc, console, URL, setTimeout:options.setTimeout||setTimeout, clearTimeout:options.clearTimeout||clearTimeout, crypto: options.crypto || globalThis.crypto, confirm: options.confirm || (()=>false), alert: m => notices.push(m), localStorage: {getItem: k=>storage.get(k), setItem: (k,v)=>storage.set(k,v)}});
  const h = window.__test;
  const bookings = [], responses = new Map();
  h.DataStore.getBookings = async () => bookings;
  h.DataStore.saveBooking = async b => { const i = bookings.findIndex(x=>x.nbid === b.nbid); if(i === -1) bookings.push(b); else bookings[i] = b; };
  h.DataStore.getResponse = async (nbid,suite) => responses.get(nbid+'_'+suite) || null;
  h.DataStore.saveResponse = async (nbid,suite,response,isComplete) => { responses.set(nbid+'_'+suite, {...response, Status: isComplete ? 'Complete' : 'Partial'}); };
  h.appRole='admin';window.KishindoApp.currentStaffRole='admin';
  h.bookings = bookings; h.responses = responses; h.notices = notices; h.doc = doc; h.storage = storage; h.app = window.KishindoApp;
  return h;
}

const headers = [
  'NBID','Room','Guest #','Guest Prefix','Guest Name','Guest Surname','Client Number',
  'Arrival Date','Last Night','Check-Out Date','Nationality','Room / Bed Configuration',
  'Dietary Information','Medical / Allergy Information','Insurance Information','Arrival Details','Departure Details','Number of Adults'
];
const sample = ['87654321','1 – Tibo','1','Dr','Alex Morgan','van Dijk','222',
  '2027-12-29','2027-12-31','2027-12-31','Dutch','Twin Beds','Vegetarian','Example allergy','Test insurance','Pickup 10h00','Road shuttle 09h30',2];

test('both mapping previews detect split names and every requested import field', () => {
  const h = harness();
  for (const detector of [h.detectNightsBridgeColumns, h.detectGuestSheetColumns]) {
    const parsed = detector([headers,sample]);
    assert.equal(parsed.titleIdx,3); assert.equal(parsed.firstNameIdx,4); assert.equal(parsed.surnameIdx,5);
    assert.equal(parsed.nameIdx,-1); assert.equal(parsed.countryIdx,10); assert.equal(parsed.bedIdx,11);
    assert.equal(parsed.dietIdx,12); assert.equal(parsed.medIdx,13); assert.equal(parsed.insuranceIdx,14);
    assert.equal(parsed.arrivalDetailsIdx,15); assert.equal(parsed.departureDetailsIdx,16);
    const name = h.extractImportNameParts(sample,parsed);
    assert.equal(name.fullName,'Dr Alex Morgan van Dijk');
  }
  const master = h.detectNightsBridgeColumns([headers,sample]);
  assert.equal(master.checkinIdx,7); assert.equal(master.lastNightIdx,8); assert.equal(master.checkoutIdx,9);
  const el = {style:{}, innerHTML:''};
  h.doc.getElementById = () => el;
  h.renderNightsBridgeMappingPreview(master);
  for (const label of ['Guest Prefix','Guest Name / Given Name','Guest Surname','Nationality','Room / Bed Configuration','Dietary Information','Medical / Allergy Information','Insurance Information','Arrival Information','Departure Information','Last Night','Check-Out Date']) assert.ok(el.innerHTML.includes(label), label);
});

test('Last Night + 1 is used across year end, and departure details are not a checkout date', () => {
  const h = harness();
  const master = h.detectNightsBridgeColumns([headers,sample]);
  const stay = h.resolveImportStay(sample,master);
  assert.equal(stay.checkIn,'2027-12-29'); assert.equal(stay.lastNight,'2027-12-31'); assert.equal(stay.checkOut,'2028-01-01'); assert.equal(stay.nights,3);
  const explicit = [...sample]; explicit[8]=''; explicit[9]='2028-01-02';
  assert.equal(h.resolveImportStay(explicit,master).checkOut,'2028-01-02');
  const invalid = [...sample]; invalid[8]='not-a-date';
  assert.equal(h.resolveImportStay(invalid,master),null);
  const simple = h.detectNightsBridgeColumns([['NBID','Room','Guest Name','Arrival Date','Last Night','Departure Details'],['76543210','2 Ussuri','Ms Taylor Reed','2027-02-27','2027-02-28','Transfer 9 am']]);
  assert.equal(simple.checkoutIdx,-1); assert.equal(simple.departureDetailsIdx,5);
  assert.equal(h.resolveImportStay(simple.dataRows[0],simple).checkOut,'2027-03-01');
  assert.equal(h.extractImportNameParts(simple.dataRows[0],simple).fullName,'Ms Taylor Reed');
});

test('master records retain all guest-specific details and normalized bed, with idempotent linking', async () => {
  const h = harness();
  const second = [...sample]; second[2]='2'; second[3]='Ms'; second[4]='Jamie'; second[5]='Doe'; second[6]='223'; second[10]='French'; second[12]='Gluten-free'; second[13]='None'; second[14]='Second policy';
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,sample,second]);
  h.State.pendingGuestParsedColumns={nbidIdx:0, dataRows:[]}; // no second file needed
  await h.processNightsBridgeImport();
  assert.equal(h.bookings.length,1);
  const b=h.bookings[0], resp=h.responses.get('87654321_Tibo');
  assert.equal(b.checkOut,'2028-01-01'); assert.equal(b.lastNight,'2027-12-31'); assert.equal(b.suites[0].bedConfig,'Twin Beds');
  assert.equal(resp.Guest1Prefix,'Dr'); assert.equal(resp.Guest1FirstName,'Alex Morgan'); assert.equal(resp.Guest1Surname,'van Dijk');
  assert.equal(resp.Guest1Nationality,'Dutch'); assert.equal(resp.Guest1DietaryRequirements,'Vegetarian'); assert.equal(resp.Guest1HasDiet,'Yes'); assert.equal(resp.Guest1MedicalConditions,'Example allergy'); assert.equal(resp.Guest1HasMed,'Yes');
  assert.equal(resp.Guest1InsuranceDetails,'Test insurance'); assert.equal(resp.Guest1ArrivalDetails,'Pickup 10h00'); assert.equal(resp.Guest1DepartureDetails,'Road shuttle 09h30');
  assert.equal(resp.Guest2FullName,'Ms Jamie Doe'); assert.equal(resp.Guest2Nationality,'French'); assert.equal(resp.Guest2HasMed,'No');
  assert.equal(resp.Guest2InsuranceDetails,'Second policy'); assert.equal(resp.RoomConfiguration,'Twin Beds');
  await h.processNightsBridgeImport();
  assert.equal(h.bookings.length,1); assert.equal(h.responses.get('87654321_Tibo').Guest1InsuranceDetails,'Test insurance');
});

test('unknown rooms and conflicting guest slots are skipped rather than assigning medical details to another guest', async () => {
  const h = harness();
  const b={nbid:'87654321',checkIn:'2027-12-29',checkOut:'2028-01-01',guestCount:2,suites:[{name:'Tibo',guestCount:2,bedConfig:'King Bed'}]};
  const other=[...sample]; other[1]='Unknown room';
  h.responses.set(b.nbid+'_Tibo',{Guest1FullName:'Different Person'});
  const parsed=h.detectGuestSheetColumns([headers,other,sample]);
  const result=await h.applyLinkedGuestSheet(parsed,[b]);
  assert.equal(result.guestsLinkedCount,0); assert.equal(result.unmatchedGuestRows,2);
  assert.equal(h.responses.get(b.nbid+'_Tibo').Guest1MedicalConditions,undefined);
});

function installImportUI(h) {
  const history = [];
  const status = { hidden:true, dataset:{}, set textContent(v) { this.last=v; history.push(v); }, get textContent(){return this.last;} };
  const button = {disabled:false,textContent:'Import & Link Bookings'};
  const modal = {querySelectorAll:()=>[button]};
  const els = {nb_import_status:status, nb_import_button:button, nightsBridgeModal:modal};
  h.doc.getElementById = id => els[id] || null;
  return {status, button, history};
}

test('227-row import reports progress, batches reservation writes and merges arrival/departure text', async () => {
  const h = harness(), ui = installImportUI(h);
  const records = new Map();
  const batchSizes = [];
  let activeWrites = 0, highestConcurrency = 0;
  h.DataStore.db = {};
  h.DataStore.staffApiRequest=async(path,options)=>{
    assert.equal(path,'/api/staff/reservations');
    if(!options)return {ok:true};
    const rows=options.body.bookings;
    assert.equal(options.body.action,'import-insert');
    batchSizes.push(rows.length);
    for(const booking of rows){
      assert.ok(!records.has(booking.nbid),'existing record must never be inserted/upserted');
      records.set(booking.nbid,structuredClone(booking));
    }
    return {rows:rows.map(b=>({nbid:b.nbid,updated_at:'version-1'}))};
  };
  h.DataStore.getBookings = async () => Array.from(records.values(), value=>structuredClone(value));
  h.DataStore.getImportBookings = async () => {
    h.DataStore.importBookingVersions = new Map([...records.keys()].map(id=>[id,'version-1']));
    return h.DataStore.getBookings();
  };
  h.DataStore.getImportResponse = h.DataStore.getResponse;
  h.DataStore.saveImportBooking = async booking => {records.set(booking.nbid,structuredClone(booking));};
  h.DataStore.saveImportResponse = async (nbid,suite,response,isComplete) => {
    assert.ok(records.has(nbid),'booking must be saved before guest details');
    activeWrites++; highestConcurrency = Math.max(highestConcurrency,activeWrites);
    await Promise.resolve();
    h.responses.set(nbid+'_'+suite, {...response,Status:isComplete?'Complete':'Partial'});
    activeWrites--;
  };
  const rows = Array.from({length:227}, (_,i) => {
    const row = [...sample]; row[0] = String(80000000+i); row[6]=String(1000+i); return row;
  });
  h.State.pendingParsedColumns = h.detectNightsBridgeColumns([headers,...rows]);
  await h.processNightsBridgeImport();
  assert.equal(records.size,227); assert.equal(h.responses.size,227);
  assert.deepEqual(batchSizes,[40,40,40,40,40,27]);
  assert.ok(highestConcurrency > 1 && highestConcurrency <= 6);
  assert.equal(ui.status.dataset.kind,'success');
  assert.match(ui.status.textContent,/227 new reservation/);
  assert.match(ui.status.textContent,/227 guest row/);
  assert.ok(ui.history.some(v=>v.includes('Saving 40 of 227')));
  assert.ok(ui.history.some(v=>v.includes('227 of 227')));
  assert.equal(ui.button.disabled,false);
  const response = h.responses.get('80000000_Tibo');
  assert.equal(response.ArrivalDetails,'Pickup 10h00'); assert.equal(response.DepartureDetails,'Road shuttle 09h30');
  assert.equal(response.FlightInDetails,undefined); assert.equal(response.FlightOutDetails,undefined);
  await h.processNightsBridgeImport();
  assert.equal(records.size,227); assert.equal(h.responses.size,227);
  assert.equal(ui.status.dataset.kind,'success');
  assert.match(ui.status.textContent,/0 new reservation/);
});

test('database failure shows the actual error, restores controls and never displays success', async () => {
  const h=harness(), ui=installImportUI(h);
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,sample]);
  h.DataStore.getImportBookings=async()=>{h.DataStore.importBookingVersions=new Map();return [];};
  h.DataStore.db={};
  h.DataStore.staffApiRequest=async(path,options)=>{if(!options)return {ok:true};throw Object.assign(new Error('permission denied for table bookings'),{code:'42501'});};
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'error');
  assert.match(ui.status.textContent,/Saving 0 of 1 reservations/);
  assert.match(ui.status.textContent,/permission denied for table bookings/);
  assert.match(ui.status.textContent,/42501/);
  assert.equal(ui.button.disabled,false);
  assert.equal(h.State.importInProgress,false);
});

test('all invalid dates result in visible validation failure and no writes', async () => {
  const h=harness(), ui=installImportUI(h);
  const bad=[...sample]; bad[8]='not a date';
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,bad]);
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'error');
  assert.match(ui.status.textContent,/1 invalid or missing stay dates/);
  assert.equal(h.responses.size,0); assert.equal(h.bookings.length,0);
});

test('legacy free-text flight columns are still mapped as arrival/departure information', () => {
  const h=harness();
  const parsed=h.detectGuestSheetColumns([['NBID','Room','Guest Name','Flight In Details','Flight Out Details'],['80001111','Tibo','Test Guest','Arrival transfer','Departure transfer']]);
  assert.equal(parsed.arrivalDetailsIdx,3); assert.equal(parsed.departureDetailsIdx,4);
  assert.equal(parsed.flightInIdx,undefined); assert.equal(parsed.flightOutIdx,undefined);
  const el={style:{},innerHTML:''}; h.doc.getElementById=()=>el;
  h.renderGuestSheetMappingPreview(parsed);
  assert.doesNotMatch(el.innerHTML,/<strong>Arrival Flight Details|<strong>Departure Flight Details/);
});

test('historical arrival and flight text are retained together without repeating the flight', () => {
  const h=harness();
  const response={ArrivalDetails:'Road shuttle',FlightInDetails:'Flight at 10h20',DepartureDetails:'Transfer 9h00',FlightOutDetails:'Flight at 14h20'};
  assert.equal(h.travelInformation(response,'arrival'),'Road shuttle; Flight at 10h20');
  assert.equal(h.travelInformation(response,'departure'),'Transfer 9h00; Flight at 14h20');
  response.ArrivalDetails='Road shuttle; Flight at 10h20';
  assert.equal(h.travelInformation(response,'arrival'),'Road shuttle; Flight at 10h20');
});

test('CSV report keeps columns aligned for guest rows and pending suites, including structured flight columns', async () => {
  const h=harness();
  const b={nbid:'87654321', checkIn:'2027-12-29',checkOut:'2028-01-01',lastNight:'2027-12-31',guestCount:2,suites:[{name:'Tibo',status:'Partial',guestCount:2,bedConfig:'King Bed'},{name:'Zaria',status:'Pending',guestCount:2}]};
  h.bookings.push(b);
  h.responses.set('87654321_Tibo',{Guest1FullName:'Test Guest',ArrivalDetails:'Pickup',FlightInDetails:'Legacy flight',DepartureDetails:'Transfer',ReasonsForStayOther:'Bird photography',Status:'Partial'});
  let csv='';
  h.doc.createElement=()=>({setAttribute:(key,value)=>{if(key==='href')csv=decodeURI(value).split('data:text/csv;charset=utf-8,')[1];},click(){}});
  h.doc.body={appendChild(){},removeChild(){}};
  await h.downloadCSV();
  const rows=csv.split('\n').map(row=>row.slice(1,-1).split('","'));
  assert.equal(rows.length,3);
  assert.equal(rows[0].length,rows[1].length);
  assert.equal(rows[0].length,rows[2].length);
  assert.equal(rows[1][rows[0].indexOf('Arrival_Information')],'Pickup; Legacy flight');
  assert.equal(rows[1][rows[0].indexOf('Departure_Information')],'Transfer');
  assert.equal(rows[1][rows[0].indexOf('Last_Night')],'2027-12-31');
  assert.equal(rows[0].includes('Flight_In_Details'),false);
  assert.ok(rows[0].includes('Inbound Flight Arrival Time (Local)'));
  assert.equal(rows[1][rows[0].indexOf('Other_Specific_Interests')],'Bird photography');
});

test('dashboard sorts by check-in date first and by numeric NBID for the same date', () => {
  const h=harness();
  const original=[
    {nbid:'100',checkIn:'2027-01-02'},
    {nbid:'90',checkIn:'2027-01-03'},
    {nbid:'300',checkIn:'2027-01-01'},
    {nbid:'99',checkIn:'2027-01-02'},
    {nbid:'1',checkIn:''},
    {nbid:'2',checkIn:'not a date'}
  ];
  assert.deepEqual(Array.from(h.sortBookingsForDashboard(original), b=>b.nbid),['300','99','100','90','1','2']);
  assert.deepEqual(original.map(b=>b.nbid),['100','90','300','99','1','2']);
});

test('payment stages distinguish paid, outstanding, deposit paid and legacy labels', () => {
  const h=harness();
  const cases = {
    'Sanctuary Ready (Balance Cleared)':'Fully Paid',
    'Fully Paid':'Fully Paid',
    'Paid in Full':'Fully Paid',
    'Balance Cleared':'Fully Paid',
    'Full Payment Received':'Fully Paid',
    'Outstanding Balance':'Outstanding Balance',
    'Unpaid':'Outstanding Balance',
    'Partially Paid':'Outstanding Balance',
    'Not fully paid':'Outstanding Balance',
    'Balance due':'Outstanding Balance',
    'Confirmed (Deposit Paid)':'Confirmed',
    'Awaiting Deposit':'Provisional',
    'Cancelled':'Cancelled'
  };
  for (const [raw,expected] of Object.entries(cases)) assert.equal(h.normalizeBookingStage(raw),expected,raw);
  assert.equal(h.bookingStageBadge('Sanctuary Ready'),'badge-paid');
  assert.equal(h.bookingStageBadge('Outstanding Balance'),'badge-outstanding');
});

test('NightsBridge import never interprets partial/unpaid reservations as fully paid', async () => {
  const h=harness(), ui=installImportUI(h);
  const rows=['Fully Paid','Partially Paid','Deposit Paid','Confirmed','Unpaid','Provisional','Cancelled'].map((status,i)=>{
    const row=[...sample]; row[0]=String(88880000+i); return [...row,status];
  });
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Booking Status'],...rows]);
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'success');
  assert.deepEqual(h.bookings.map(b=>b.stage),['Fully Paid','Outstanding Balance','Confirmed','Confirmed','Outstanding Balance','Provisional','Cancelled']);
});

test('outstanding and paid email templates use separate payment wording and point to the guest portal, not admin', () => {
  const h=harness(), element={textContent:''};
  h.doc.getElementById=()=>element;
  const booking={nbid:'87654321',bookingType:'Direct',contactName:'Test Guest',checkIn:'2027-12-29',checkOut:'2028-01-01',balanceDue:'2027-11-14',nights:3,guestCount:2,suites:[]};
  h.updateEmailPreview(booking,'outstanding');
  assert.match(element.textContent,/Account Status: +OUTSTANDING BALANCE/);
  assert.doesNotMatch(element.textContent,/full payment.*received/i);
  assert.match(element.textContent,/Guest Portal: https:\/\/test.example\//);
  assert.doesNotMatch(element.textContent,/test.example\/admin/);
  h.updateEmailPreview(booking,'paid');
  assert.match(element.textContent,/Account Status: +FULLY PAID/);
  assert.doesNotMatch(element.textContent,/SANCTUARY READY/);
});

test('booking stage options and email dispatcher labels match on every staff page', () => {
  const expected=['Provisional (Awaiting Deposit)','Confirmed (Deposit Received)','Outstanding Balance','Fully Paid','Cancelled (Noted / Inactive)'];
  for (const file of ['admin.html','administrator.html','staff.html']) {
    const html=readFileSync(new URL('../'+file,import.meta.url),'utf8');
    for (const id of ['nb_stage','eb_stage']) {
      const section=html.match(new RegExp('<select id="'+id+'">([\\s\\S]*?)</select>'))[1];
      const labels=Array.from(section.matchAll(/<option value="[^"]+">([^<]+)<\/option>/g),m=>m[1]);
      assert.deepEqual(labels,expected,file+' '+id);
    }
    const emails=Array.from(html.matchAll(/<button[^>]*email-tab-btn[^>]*>([^<]+)<\/button>/g),m=>m[1]);
    assert.deepEqual(emails,expected,file+' dispatcher');
  }
});

test('cancelled email preview does not include a guest invitation or imply a payment refund', () => {
  const h=harness(), element={textContent:''};
  h.doc.getElementById=()=>element;
  h.updateEmailPreview({nbid:'87654321',bookingType:'Direct',contactName:'Test Guest',checkIn:'2027-12-29',checkOut:'2028-01-01',suites:[{name:'Tibo',pin:'8765-123'}]},'cancelled');
  assert.match(element.textContent,/RESERVATION CANCELLED/);
  assert.doesNotMatch(element.textContent,/Guest Portal|PIN:|8765-123|fully paid|refund/i);
});

test('Special Instructions auto-map to Other specific interests in both spreadsheet previews', () => {
  const h=harness(), sheet=[[...headers,'Special Instructions','Special Occasions'],[...sample,'Bird photography; sunrise','Anniversary']];
  for (const fn of [h.detectNightsBridgeColumns,h.detectGuestSheetColumns]) {
    const parsed=fn(sheet);
    assert.equal(parsed.interestsIdx,headers.length);
    assert.equal(parsed.notesIdx,headers.length+1);
    const el={style:{},innerHTML:''};
    h.doc.getElementById=()=>el;
    if (fn===h.detectNightsBridgeColumns) h.renderNightsBridgeMappingPreview(parsed);
    else h.renderGuestSheetMappingPreview(parsed);
    assert.match(el.innerHTML,/<strong>Other specific interests:<\/strong>/);
    assert.match(el.innerHTML,/Special Instructions/);
  }
});

test('imported instructions preserve existing interests and celebrations', async () => {
  const h=harness(), ui=installImportUI(h);
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Special Instructions'],[...sample,'Bird photography; sunrise']]);
  h.responses.set('87654321_Tibo',{nbid:'87654321',suite:'Tibo',Guest1FullName:'Dr Alex Morgan van Dijk',ReasonsForStayOther:'Landscape photography',SpecialOccasions:'Anniversary'});
  await h.processNightsBridgeImport();
  let response=h.responses.get('87654321_Tibo');
  assert.equal(ui.status.dataset.kind,'success');
  assert.equal(response.ReasonsForStayOther,'Landscape photography');
  assert.equal(response.SpecialOccasions,'Anniversary');
  await h.processNightsBridgeImport();
  response=h.responses.get('87654321_Tibo');
  assert.equal(response.ReasonsForStayOther,'Landscape photography');
  const ops=h.buildOperationsSummary(h.bookings[0],[response]);
  assert.match(ops,/Special Requests:\n    • Anniversary\n    • Landscape photography/);
  assert.doesNotMatch(ops,/Other specific interests:|Special instructions:/);
  const el={innerHTML:''}; h.doc.getElementById=()=>el;
  h.renderRoomingDetailCards(h.bookings[0],[response]);
  assert.match(el.innerHTML,/Other specific interests:<\/strong> Landscape photography/);
  const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
  assert.match(html,/<textarea name="ReasonsForStayOther"/);
});

test('older saved Special Instructions mapping is redirected away from Special Occasions', () => {
  const h=harness(), sheet=[[...headers,'Special Instructions','Special Occasions'],[...sample,'Bird photography','Anniversary']];
  const signature=h.detectGuestSheetColumns(sheet).headerSignature;
  h.storage.set('kishindo_nb_guest_col_map_v2',JSON.stringify({[signature]:{notesIdx:headers.length}}));
  const parsed=h.detectGuestSheetColumns(sheet);
  assert.equal(parsed.interestsIdx,headers.length);
  assert.equal(parsed.notesIdx,headers.length+1);
});

test('a four-guest NBID across two suites imports two local guests in each suite, even with global guest numbers and repeated booking pax', async () => {
  const h=harness(), ui=installImportUI(h);
  const rows=Array.from({length:4},(_,i)=>{
    const row=[...sample]; row[1]=i<2?'1 – Tibo':'2 – Ussuri';
    row[2]=String(i+1); row[4]=['Anna','Ben','Cara','Dan'][i]; row[5]='Example'; row[6]=String(101+i); row[17]=4;
    return row;
  });
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,...rows]);
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'success');
  assert.equal(h.bookings.length,1);
  assert.equal(h.bookings[0].guestCount,4);
  assert.deepEqual(Array.from(h.bookings[0].suites,s=>s.guestCount),[2,2]);
  const first=h.responses.get('87654321_Tibo'), second=h.responses.get('87654321_Ussuri');
  assert.equal(first.Guest1FirstName,'Anna'); assert.equal(first.Guest2FirstName,'Ben');
  assert.equal(second.Guest1FirstName,'Cara'); assert.equal(second.Guest2FirstName,'Dan');
  for (const response of [first,second]) {
    assert.equal(response.Guest3FullName,undefined);
    assert.equal(response.Guest4FullName,undefined);
    assert.equal(response.HasGuest3,undefined);
  }
  assert.doesNotMatch(JSON.stringify(second),/Anna|Ben/);
});

test('three and four actual guests in a suite are numbered locally without including the other suite', async () => {
  const h=harness();
  const rows=Array.from({length:6},(_,i)=>{
    const row=[...sample]; row[1]=i<2?'Tibo':'Ussuri'; row[2]=String(i+1);
    row[4]=['First','Second','Third','Fourth','Fifth','Sixth'][i]; row[5]='Example'; row[6]=String(101+i); row[17]=6; return row;
  });
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,...rows]);
  await h.processNightsBridgeImport();
  const second=h.responses.get('87654321_Ussuri');
  assert.deepEqual(Array.from(h.bookings[0].suites,s=>s.guestCount),[2,4]);
  assert.equal(second.Guest1FirstName,'Third');
  assert.equal(second.Guest3FirstName,'Fifth');
  assert.equal(second.Guest4FirstName,'Sixth');
  assert.equal(h.bookings[0].guestCount,6);
});

test('an ambiguous duplicate named guest listed in two suites is not copied to either room', async () => {
  const h=harness(), ui=installImportUI(h);
  const duplicate=[...sample]; duplicate[1]='Ussuri'; duplicate[2]='3';
  const other=[...sample]; other[1]='Ussuri'; other[2]='4'; other[4]='Other'; other[5]='Example'; other[6]='991';
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,sample,duplicate,other]);
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'warning');
  assert.match(ui.status.textContent,/2 guest row\(s\) skipped/);
  assert.equal(h.responses.get('87654321_Tibo'),undefined);
  assert.equal(h.responses.get('87654321_Ussuri').Guest1FirstName,'Other');
});

test('reimport only fills empty fields and preserves dates, room configuration, completed status, explicit No answers, phone, travel and interests', async () => {
  const h=harness(),ui=installImportUI(h);
  const existing={
    nbid:'87654321',stage:'Fully Paid',contactName:'Dr Alex Morgan van Dijk',contactEmail:'existing@example.test',
    checkIn:'2028-01-05',checkOut:'2028-01-08',lastNight:'2028-01-07',nights:3,guestCount:2,
    suites:[{name:'Tibo',pin:'8765-900',guestCount:2,bedConfig:'King Bed',status:'Complete'}]
  };
  h.bookings.push(existing);
  const answers={nbid:'87654321',suite:'Tibo',Status:'Complete',CheckInDate:'2028-01-05',CheckOutDate:'2028-01-08',
    Guest1FullName:'Dr Alex Morgan van Dijk',Guest1Prefix:'Dr',Guest1FirstName:'Alex Morgan',Guest1Surname:'van Dijk',
    Guest1Nationality:'',Guest1HasDiet:'No',HasDietaryPreferences:'No',Guest1HasMed:'No',
    Guest1MedicalConditions:'None',HasMedicalConditions:'No',RoomConfiguration:'King Bed',
    ReasonsForStayOther:'Existing interests',ArrivalDetails:'Existing arrival',DepartureDetails:'Existing departure',
    InsuranceDetails:'Existing insurance',GuestContactNumbers:'Existing phone',SpecialOccasions:'Existing celebration',
    PrimaryEmail:'existing@example.test',HasGuest2:'Yes',Guest2FullName:'Another Guest'};
  h.responses.set('87654321_Tibo',{...answers});
  const row=[...sample,'Different interests','New phone','New occasion','different@example.test','Outstanding Balance'];
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Special Instructions','Phone','Special Occasions','Email','Booking Status'],row]);
  await h.processNightsBridgeImport();
  assert.equal(ui.status.dataset.kind,'success');
  for (const [key,val] of Object.entries(answers)) if(!['Guest1Nationality','Status'].includes(key)) assert.equal(h.responses.get('87654321_Tibo')[key],val,key);
  assert.equal(h.responses.get('87654321_Tibo').Guest1Nationality,'Dutch');
  assert.equal(h.responses.get('87654321_Tibo').Status,'Partial');
  assert.equal(h.responses.get('87654321_Tibo').Guest1DietaryRequirements,undefined);
  assert.equal(h.responses.get('87654321_Tibo').Guest1InsuranceDetails,'Test insurance');
  for(const [key,value] of Object.entries({stage:'Fully Paid',contactEmail:'existing@example.test',checkIn:'2028-01-05',checkOut:'2028-01-08',lastNight:'2028-01-07',nights:3,guestCount:2})) assert.equal(existing[key],value);
  assert.equal(existing.suites[0].pin,'8765-900'); assert.equal(existing.suites[0].bedConfig,'King Bed');
  const saved=structuredClone(h.responses.get('87654321_Tibo'));
  let writes=0; h.DataStore.saveImportResponse=async()=>{writes++;}; h.DataStore.saveImportBooking=async()=>{writes++;};
  await h.processNightsBridgeImport();
  assert.equal(writes,0,'repeat import of identical information must not make writes');
  assert.deepEqual(h.responses.get('87654321_Tibo'),saved);
});

test('import fills blank last-night from existing checkout instead of replacing saved dates', () => {
  const h=harness(), record={checkIn:'2028-01-05',checkOut:'2028-01-08',lastNight:'',nights:null};
  assert.equal(h.fillMissingStay(record,{checkIn:'2027-12-29',checkOut:'2028-01-01'}),true);
  assert.deepEqual(record,{checkIn:'2028-01-05',checkOut:'2028-01-08',lastNight:'2028-01-07',nights:3});
});

test('guest form reset clears names, private notes and checkbox selections before a different PIN session', () => {
  const h=harness();
  const text={type:'text',tagName:'INPUT',value:'Prior room guest',defaultValue:''};
  const area={type:'textarea',tagName:'TEXTAREA',value:'Prior room private information',defaultValue:''};
  const box={type:'checkbox',checked:true,defaultChecked:false,closest:()=>({classList:{toggle(){}}})};
  const radio={type:'radio',checked:false,defaultChecked:true,closest:()=>({classList:{toggle(){}}})};
  h.doc.getElementById=()=>({querySelectorAll:()=>[text,area,box,radio]});
  h.resetGuestFormFields();
  assert.equal(text.value,''); assert.equal(area.value,''); assert.equal(box.checked,false); assert.equal(radio.checked,true);
});

for (let rejectAt=0;rejectAt<3;rejectAt++) {
  test(`Clear All Bookings stops on No at confirmation ${rejectAt+1} and makes no delete call`, async () => {
    let confirmations=0, clears=0;
    const h=harness({confirm:()=>confirmations++!==rejectAt});
    h.DataStore.getUserRole=async()=> 'admin';
    h.bookings.push({nbid:'99900001'});
    h.DataStore.clearAllBookings=async()=>{clears++;};
    const status={hidden:true,style:{},textContent:''};
    h.doc.getElementById=id=>id==='clearBookingsStatus'?status:null;
    await h.app.clearDatabaseAction();
    assert.equal(confirmations,rejectAt+1); assert.equal(clears,0);
    assert.equal(h.bookings.length,1); assert.match(status.textContent,/cancelled.*Nothing was deleted/i);
  });
}

test('Clear All Bookings issues exactly one clear only after three confirmations and verifies empty dashboard', async () => {
  let confirmations=0, clears=0;
  const h=harness({confirm:()=>{confirmations++;return true;}});
  h.DataStore.getUserRole=async()=> 'admin';
  h.bookings.push({nbid:'99900001'});
  h.DataStore.clearAllBookings=async()=>{clears++;h.bookings.length=0;};
  const status={hidden:true,style:{},textContent:''};
  h.doc.getElementById=id=>id==='clearBookingsStatus'?status:{style:{}};
  await h.app.clearDatabaseAction();
  assert.equal(confirmations,3); assert.equal(clears,1);
  assert.equal(h.bookings.length,0); assert.match(status.textContent,/were cleared/);
});

test('Clear All Bookings reports failures and never claims success when database still contains a booking', async () => {
  const h=harness({confirm:()=>true});
  h.DataStore.getUserRole=async()=> 'admin';
  h.bookings.push({nbid:'99900001'});
  h.DataStore.clearAllBookings=async()=>{};
  const status={hidden:true,style:{},textContent:''};
  h.doc.getElementById=id=>id==='clearBookingsStatus'?status:null;
  await h.app.clearDatabaseAction();
  assert.match(status.textContent,/could not be verified/);
  assert.equal(h.bookings.length,1);
});

test('production clear is restricted to admin, uses a filtered delete, and checks exact remaining count (mock database)', async () => {
  const h=harness(); let deletes=0;
  h.DataStore.getUserRole=async()=> 'admin';
  h.DataStore.db={from:table=>{
    assert.equal(table,'bookings');
    return {delete:()=>({neq:async(key,val)=>{assert.equal(key,'nbid');assert.equal(val,'');deletes++;return {error:null};}}),
      select:async()=>({error:null,count:0})};
  }};
  await h.DataStore.clearAllBookings();
  assert.equal(deletes,1);
  h.DataStore.getUserRole=async()=> 'anchor';
  await assert.rejects(h.DataStore.clearAllBookings(),/Administrator/);
  assert.equal(deletes,1);
});

test('optimistic import writes fail rather than replacing a response or booking changed since read', async () => {
  const h=harness();
  const filters=[];
  h.DataStore.importBookingVersions=new Map([['1234','old-version']]);
  h.DataStore.importResponseVersions=new Map([[JSON.stringify(['1234','Tibo']),'old-response-version']]);
  h.DataStore.db={};
  h.DataStore.staffApiRequest=async(path,options)=>{
    filters.push(options.body);
    throw new Error(options.body.action==='import-booking'?'A reservation changed during import.':'A guest updated their form during import.');
  };
  await assert.rejects(h.DataStore.saveImportBooking({nbid:'1234'}),/changed during import/);
  await assert.rejects(h.DataStore.saveImportResponse('1234','Tibo',{},false),/updated their form during import/);
  assert.equal(filters[0].version,'old-version');
  assert.equal(filters[1].version,'old-response-version');
});

test('partial anonymous linked row for Guest #2 never fills Guest #1 medical information', async () => {
  const h=harness();
  const b={nbid:'87654321',checkIn:'2027-12-29',checkOut:'2028-01-01',guestCount:2,suites:[{name:'Tibo',guestCount:2,bedConfig:'King Bed',status:'Partial'}]};
  h.bookings.push(b);
  h.responses.set('87654321_Tibo',{nbid:b.nbid,suite:'Tibo',Status:'Partial',Guest1FullName:'First Guest',Guest2FullName:'Second Guest',HasGuest2:'Yes'});
  const sheet=h.detectGuestSheetColumns([['NBID','Room','Guest #','Medical / Allergy Information'],[b.nbid,'Tibo','2','Example allergy']]);
  assert.equal((await h.applyLinkedGuestSheet(sheet,[b])).guestsLinkedCount,1);
  const response=h.responses.get('87654321_Tibo');
  assert.equal(response.Guest1MedicalConditions,undefined);
  assert.equal(response.Guest2MedicalConditions,'Example allergy');
});

function installTeamUI(h, password = 'example-password') {
  const status = {hidden:true, style:{}, setAttribute() {}, textContent:''};
  const button = {disabled:false, textContent:'Create Team User'};
  const fields = {
    team_user_name:{value:'Example Team Member'},
    team_user_email:{value:'team@example.com'},
    team_user_password:{value:password},
    team_user_role:{value:'anchor'},
    teamUserStatus:status,
    createTeamUserBtn:button
  };
  h.doc.getElementById = id => fields[id] || null;
  h.app.currentStaffRole = 'admin';
  h.DataStore.getStaffUser = async () => null;
  h.app.renderTeamMembersList = async () => {};
  return {status, button, fields};
}

test('team creation displays an explicit error for a password shorter than eight characters before any write', async () => {
  const h = harness(), ui = installTeamUI(h, 'short12');
  let writes = 0;
  h.DataStore.saveStaffUser = async () => {writes++;};
  await h.app.submitAddTeamUser();
  assert.equal(writes,0);
  assert.match(ui.status.textContent,/at least 8 characters/);
  assert.equal(ui.status.hidden,false);
});

test('team creation displays the actual server failure, keeps form inputs and enables retry', async () => {
  const h = harness(), ui = installTeamUI(h);
  h.DataStore.saveStaffUser = async () => {assert.equal(ui.button.disabled,true); throw new Error('That email already exists.');};
  await h.app.submitAddTeamUser();
  assert.match(ui.status.textContent,/That email already exists/);
  assert.equal(ui.fields.team_user_email.value,'team@example.com');
  assert.equal(ui.button.disabled,false);
});

test('team creation confirms successful save, refreshes list and clears password', async () => {
  const h = harness(), ui = installTeamUI(h);
  let renders = 0, writes = 0;
  h.app.renderTeamMembersList = async () => {renders++;};
  h.DataStore.saveStaffUser = async u => {writes++; assert.equal(u.allowUpdate,false);};
  await h.app.submitAddTeamUser();
  assert.equal(writes,1); assert.equal(renders,1);
  assert.match(ui.status.textContent,/created successfully/);
  assert.equal(ui.fields.team_user_password.value,'');
  assert.equal(ui.button.disabled,false);
});

test('team creation stops when admin declines updating an existing email', async () => {
  const h = harness({confirm:()=>false}), ui=installTeamUI(h);
  h.DataStore.getStaffUser=async()=>({role:'anchor'});
  let writes=0; h.DataStore.saveStaffUser=async()=>{writes++;};
  await h.app.submitAddTeamUser();
  assert.equal(writes,0); assert.match(ui.status.textContent,/Cancelled/);
  assert.equal(ui.button.disabled,false);
});

test('team creation reports a saved account separately from a failed team-list refresh', async () => {
  const h=harness(),ui=installTeamUI(h);
  h.DataStore.saveStaffUser=async()=>{};
  h.app.renderTeamMembersList=async()=>{throw new Error('Network error');};
  await h.app.submitAddTeamUser();
  assert.match(ui.status.textContent,/was saved, but the team list could not refresh/);
  assert.equal(ui.fields.team_user_password.value,'');
});

test('every admin team form uses the server password minimum and live feedback', () => {
  for (const filename of ['admin.html','administrator.html','staff.html']) {
    const html=readFileSync(new URL('../'+filename,import.meta.url),'utf8');
    assert.match(html,/id="team_user_password"[^>]*minlength="8"/);
    assert.match(html,/id="teamUserStatus" role="status" aria-live="polite"/);
    assert.match(html,/id="createTeamUserBtn"/);
  }
});

test('PIN allocator reserves every suite and every booking with the same prefix even if random values repeat', () => {
  const h=harness({crypto:{getRandomValues(arr){arr[0]=0;return arr;}}});
  const taken=h.suitePinInventory([{nbid:'12340001',suites:[{name:'Tibo',pin:'1234-100'}]}]);
  const suites=h.allocateSuitePins('12340002',[{name:'Tibo'},{name:'Ussuri'},{name:'Zaria'},{name:'Guide'}],taken);
  assert.deepEqual(Array.from(suites,s=>s.pin),['1234-101','1234-102','1234-103','1234-104']);
  assert.equal(h.generatePin('12340003',taken),'1234-105');
  assert.equal(h.generatePin('56780001',taken),'5678-100');
});

test('manual PINs are checked across bookings and within a booking, and explicitly assigned PINs are reserved before random generation',()=>{
  const h=harness({crypto:{getRandomValues(arr){arr[0]=0;return arr;}}});
  const inventory=()=>h.suitePinInventory([{nbid:'12340001',suites:[{name:'Tibo',pin:'1234100'}]}]);
  assert.throws(()=>h.allocateSuitePins('12340002',[{name:'Zaria',pin:'1234-100'}],inventory()),/already assigned/);
  assert.throws(()=>h.allocateSuitePins('12340002',[{name:'Tibo',pin:'1234-102'},{name:'Ussuri',pin:'1234-102'}],inventory()),/already assigned/);
  const suites=h.allocateSuitePins('12340002',[{name:'Tibo'},{name:'Ussuri',pin:'1234-101'}],inventory());
  assert.deepEqual(Array.from(suites,s=>s.pin),['1234-102','1234-101']);
});

test('fresh NightsBridge reimport creates a distinct PIN for each suite and each NBID sharing a prefix',async()=>{
  const h=harness({crypto:{getRandomValues(arr){arr[0]=0;return arr;}}});
  installImportUI(h);
  const rows=[...['1 Tibo','2 Ussuri','3 Zaria','4 Guide'].map((room,i)=>{const row=[...sample];row[0]='12340001';row[1]=room;row[2]='1';row[4]='Test'+i;row[6]=String(200+i);return row;}),...['1 Tibo','2 Ussuri'].map((room,i)=>{const row=[...sample];row[0]='12340002';row[1]=room;row[2]='1';row[4]='Guest'+i;row[6]=String(300+i);return row;})];
  h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,...rows]);
  await h.processNightsBridgeImport();
  const pins=h.bookings.flatMap(b=>b.suites.map(s=>s.pin));
  assert.equal(pins.length,6);
  assert.equal(new Set(pins).size,6);
  assert.equal(h.duplicateSuitePinGroups(h.bookings).length,0);
  await h.processNightsBridgeImport();
  assert.deepEqual(h.bookings.flatMap(b=>b.suites.map(s=>s.pin)),pins);
});

test('complete NightsBridge sheet uploaded in the lower guest field creates reservations after clear with per-suite numbering',async()=>{
 const h=harness({crypto:{getRandomValues(arr){arr[0]=0;return arr;}}}),ui=installImportUI(h);
 const rows=['1 Tibo','1 Tibo','2 Ussuri','2 Ussuri'].map((room,i)=>{const r=[...sample];r[0]='12340001';r[1]=room;r[2]=String(i%2+1);r[4]='Example'+i;r[5]='Guest';r[6]=String(901+i);return r;});
 h.State.pendingGuestParsedColumns=h.detectGuestSheetColumns([headers,...rows]);
 await h.processNightsBridgeImport();
 assert.equal(h.bookings.length,1); assert.equal(h.bookings[0].suites.length,2);
 assert.equal(new Set(h.bookings[0].suites.map(s=>s.pin)).size,2);
 assert.equal(h.responses.get('12340001_Tibo').Guest1FirstName,'Example0');
 assert.equal(h.responses.get('12340001_Ussuri').Guest1FirstName,'Example2');
 assert.equal(h.responses.get('12340001_Ussuri').Guest2FirstName,'Example3');
 assert.match(ui.status.textContent,/Complete reservation spreadsheet detected/);
});

test('guest-only spreadsheet with no reservations and no stay dates displays an actionable error instead of no-op success',async()=>{
 const h=harness(),ui=installImportUI(h);
 h.State.pendingGuestParsedColumns=h.detectGuestSheetColumns([['NBID','Room','Guest #','Guest Name','Nationality'],['12340001','1 Tibo',1,'Example Guest','Dutch']]);
 await h.processNightsBridgeImport();
 assert.equal(h.bookings.length,0);
 assert.equal(ui.status.dataset.kind,'error');
 assert.match(ui.status.textContent,/No reservations exist yet/);
 assert.match(ui.status.textContent,/Arrival Date and Last Night/);
});

test('full JSON and Excel export retains every known and custom field, raw status, timestamps, guest slots and blank answers',()=>{
 const h=harness();
 const snapshot={
   bookings:[{nbid:'12340001',pin_prefix:'1234',check_in:'2027-04-01',updated_at:'booking-db-version',booking_data:{
     nbid:'12340001',stage:'Confirmed',contactName:'Example Guest',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:3,
     customBookingField:{verified:false,number:0},auditLog:[{action:'Example'}],suites:[
       {name:'Tibo',pin:'1234-321',guestCount:2,bedConfig:'Twin Beds',status:'Partial',customRoomField:'test-suite-value'},
       {name:'Ussuri',pin:'1234-654',guestCount:1,status:'Pending'}
     ]
   }}],
   responses:[{nbid:'12340001',suite:'Tibo',status:'Partial',updated_at:'response-db-version',response_data:{
     nbid:'12340001',suite:'Tibo',Status:'Partial',Guest1FullName:'Dr Example Guest',Guest1HasDiet:'No',Guest1HasMed:'Yes',Guest1MedicalConditions:'Example allergy',
     Guest2FullName:'Other Guest',Guest2CustomField:'guest-extra',BookingAgency:'Test agency',PrimaryEmail:'guest@example.com',ReasonsForStay:['Birds','Photography'],CustomFormValue:{value:0,flag:false}
   }}]
 };
 const {backup,tables}=h.buildFullExport(snapshot);
 const t=name=>tables.find(table=>table.name===name);
 const obj=(table,row)=>Object.fromEntries(table.columns.map((col,i)=>[col,row[i]]));
 const all=t('Suites & All Form Fields'),tibo=obj(all,all.rows[0]),ussuri=obj(all,all.rows[1]);
 assert.equal(all.rows.length,2);
 assert.equal(tibo['Suite / customRoomField'],'test-suite-value');
 assert.equal(tibo['Form / Guest2CustomField'],'guest-extra');
 assert.equal(tibo['Form / Guest1MedicalConditions'],'Example allergy');
 assert.equal(tibo['Form / Guest1HasDiet'],'No');
 assert.equal(tibo['Form / Guest1DOB'],null);
 assert.equal(tibo['Response Updated At'],'response-db-version');
 assert.equal(tibo['Form / CustomFormValue'].flag,false);
 assert.equal(ussuri['Form / Guest1FullName'],null);
 assert.equal(ussuri['Suite Form Status'],'Pending');
 const register=t('Consolidated Register');
 assert.equal(register.rows.length,3);
 const g1=obj(register,register.rows[0]),g2=obj(register,register.rows[1]),pending=obj(register,register.rows[2]);
 assert.equal(g1['Guest Prefix'],'Dr');
 assert.equal(g1['Medical / Allergy Information'],'Example allergy');
 assert.equal(g1['Dietary Requirements'],'None declared');
 assert.equal(g2['Guest / CustomField'],'guest-extra');
 assert.equal(g2['Guest Number'],2);
 assert.equal(pending['Guest Full Name'],null);
 assert.equal(pending['Guest Number'],1);
 assert.equal(g1['Last Night'],'2027-04-02');
 assert.equal(backup.bookings[0].customBookingField.verified,false);
 assert.equal(backup.responses['12340001_Tibo'].Guest2CustomField,'guest-extra');
 assert.equal(backup.tables.length,7);
 for(const table of tables) for(const row of table.rows) assert.equal(row.length,table.columns.length,table.name);
 // Every field on the guest portal is present even if it has never been saved.
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 for(const [,field] of html.matchAll(/(?:name|data-field)="([A-Za-z][A-Za-z0-9]+)"/g)){
   if(['viewport','description','theme','password','username'].includes(field)||!(/^(?:Guest|HasGuest|PrimaryEmail|BookingAgency|CheckIn|CheckOut|RoomConfiguration|ReasonsForStay|SpecialOccasions|TransportMethod|SelfDriveDeparture|ArrivalDetails|DepartureDetails|EmergencyContactDetails|InsuranceDetails|AdditionalInformation|HowDidYouHear)/.test(field)))continue;
   assert.ok(all.columns.includes('Form / '+field),field);
 }
});

test('XLSX workload uses matching tables, preserves arrays and long values without truncation',()=>{
 const h=harness(),long='x'.repeat(65003);
 const tables=[{name:'All Fields',columns:['NBID','Value','Choices','Flag'],rows:[['01230001',long,['A','B'],false]]}];
 const mock={utils:{
   book_new:()=>({sheets:{}}),
   aoa_to_sheet:rows=>({rows,'!ref':'A1:D2'}),
   book_append_sheet:(book,sheet,name)=>book.sheets[name]=sheet
 }};
 const wb=h.createFullExportWorkbook(tables,mock);
 assert.equal(wb.sheets['All Fields'].rows[1][0],'01230001');
 assert.equal(wb.sheets['All Fields'].rows[1][1],'[See Long Values sheet]');
 assert.equal(wb.sheets['All Fields'].rows[1][2],'["A","B"]');
 assert.equal(wb.sheets['All Fields'].rows[1][3],false);
 assert.equal(wb.sheets['Long Values'].rows.slice(1).map(r=>r[4]).join(''),long);
 assert.ok(wb.sheets['All Fields']['!autofilter']);
});

test('complete export paginates bookings and responses separately without repeatedly reading per-guest data',async()=>{
 const h=harness(),calls=[];
 h.DataStore.db={from:table=>({
   select(fields){this.fields=fields;return this;},
   order(){return this;},
   async range(start,end){
     calls.push([table,start,end,this.fields]);
     const count=table==='bookings'?501:503;
     return {data:Array.from({length:Math.max(0,Math.min(count-start,end-start+1))},(_,i)=>({nbid:String(start+i),...(table==='bookings'?{booking_data:{nbid:String(start+i)}}:{suite:'Tibo',response_data:{}})})),error:null};
   }
 })};
 const snapshot=await h.DataStore.getExportSnapshot();
 assert.equal(snapshot.bookings.length,501);
 assert.equal(snapshot.responses.length,503);
 assert.equal(calls.length,4);
 assert.match(calls[2][3],/status,updated_at/);
});

test('export preserves unallocated response data instead of silently dropping it',()=>{
 const h=harness();
 const {tables}=h.buildFullExport({bookings:[{nbid:'12340001',booking_data:{nbid:'12340001',suites:[]}}],responses:[{nbid:'12340001',suite:'Guide',status:'Complete',response_data:{Guest1FullName:'Historic Guest'}}]});
 const suites=tables.find(t=>t.name==='Suites & All Form Fields');
 assert.equal(suites.rows.length,1);
 assert.equal(suites.rows[0][suites.columns.indexOf('Suite Allocated')],false);
 assert.equal(suites.rows[0][suites.columns.indexOf('Form / Guest1FullName')],'Historic Guest');
});

test('Excel DOB serials before 2000 import as dates of birth without overwriting saved answers',async()=>{
 const h=harness();
 const dob= Math.round((Date.UTC(1967,8,7)-Date.UTC(1899,11,30))/86400000);
 const cols=[...headers,'Date of Birth'];
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([cols,[...sample,dob]]);
 await h.processNightsBridgeImport();
 assert.equal(h.responses.get('87654321_Tibo').Guest1DOB,'1967-09-07');
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([cols,[...sample,'1980-01-01']]);
 await h.processNightsBridgeImport();
 assert.equal(h.responses.get('87654321_Tibo').Guest1DOB,'1967-09-07');
});

test('staff detail identifies outstanding fields while the operations report contains actual notes only',()=>{
 const h=harness(),b={nbid:'87654321',checkIn:'2027-01-01',checkOut:'2027-01-03',guestCount:2,suites:[{name:'Tibo',guestCount:2,status:'Complete',bedConfig:'King Bed'}]};
 const r={nbid:b.nbid,suite:'Tibo',Status:'Complete',Guest1FullName:'Example Guest',Guest1HasMed:'Yes',Guest1MedicalConditions:'Example allergy',Guest1HasDiet:'Yes',Guest1DietaryRequirements:'Example diet',Guest2FullName:'Other Guest',RoomConfiguration:'Twin Beds'};
 const el={innerHTML:''};h.doc.getElementById=()=>el;
 h.renderRoomingDetailCards(b,[r]);
 assert.match(el.innerHTML,/Form status:<\/strong> Partial/);
 assert.match(el.innerHTML,/Guest 2: date of birth/);
 assert.match(el.innerHTML,/Guest 2: nationality/);
 assert.match(el.innerHTML,/Example allergy/);
 const summary=h.buildOperationsSummary(b,[r]);
 assert.doesNotMatch(summary,/Example allergy|Allergies or Medical Notes/);
 assert.match(summary,/Example Guest - Example diet/);
 assert.doesNotMatch(summary,/outstanding|Guest 2: date of birth|Guest 2: nationality/i);
 assert.match(summary,/Tibo - Twin Beds/);
 const {tables}=h.buildFullExport({bookings:[{nbid:b.nbid,booking_data:b}],responses:[{nbid:b.nbid,suite:'Tibo',status:'Complete',response_data:r}]});
 const table=tables.find(t=>t.name==='Suites & All Form Fields');
 assert.equal(table.rows[0][table.columns.indexOf('Suite Form Status')],'Partial');
 assert.ok(table.rows[0][table.columns.indexOf('Outstanding Mandatory Fields')].includes('Guest 2: date of birth'));
});

test('structured flight import maps both directions, Excel time fractions, and guest-local itineraries without overwriting',async()=>{
 const h=harness();
 const columns=[...headers,'Inbound Airline','Inbound Flight #','Inbound Flight Arrival Time','Outbound Airline','Outbound Flight Number','Outbound Flight Departure Time'];
 const row1=[...sample,'Example Airways','AB123',10.5/24,'Example Charter','CD456','13h15'];
 const row2=[...sample,'Other Airways','XY999','11:25','Other Charter','ZZ999','16:45'];row2[2]='2';row2[4]='Other';row2[5]='Guest';row2[6]='224';
 const row3=[...sample,'Separate Airline','EF777','09:30','Separate Charter','GH888','12:25'];row3[1]='2 – Ussuri';row3[2]='1';row3[4]='Third';row3[5]='Guest';row3[6]='225';
 for(const detector of [h.detectNightsBridgeColumns,h.detectGuestSheetColumns]){
   const parsed=detector([columns,row1,row2,row3]);
   for(const [key,offset] of [['inboundAirlineIdx',0],['inboundNumberIdx',1],['inboundTimeIdx',2],['outboundAirlineIdx',3],['outboundNumberIdx',4],['outboundTimeIdx',5]])assert.equal(parsed[key],headers.length+offset,key);
 }
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([columns,row1,row2,row3]);await h.processNightsBridgeImport();
 const key='87654321_Tibo',r=h.responses.get(key),other=h.responses.get('87654321_Ussuri');
 assert.equal(r.InboundFlightUsed,'Yes');assert.equal(r.InboundAirline,'Example Airways');assert.equal(r.InboundFlightNumber,'AB123');assert.equal(r.InboundFlightTime,'10:30');assert.equal(r.OutboundFlightTime,'13:15');
 assert.equal(r.Guest2InboundAirline,'Other Airways');assert.equal(r.Guest2InboundFlightTime,'11:25');assert.equal(other.InboundAirline,'Separate Airline');
 const changed=[...row1];changed[headers.length]='Changed Airways';changed[headers.length+1]='XX001';changed[headers.length+2]='14:55';
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([columns,changed,row2,row3]);await h.processNightsBridgeImport();
 assert.equal(h.responses.get(key).InboundAirline,'Example Airways');assert.equal(h.responses.get(key).InboundFlightTime,'10:30');
 const ops=h.buildOperationsSummary(h.bookings[0],[h.responses.get(key),other]);assert.match(ops,/Example Airways · AB123 · 10:30/);assert.match(ops,/Other Airways · XY999 · 11:25/);
 const {tables}=h.buildFullExport({bookings:[{nbid:'87654321',booking_data:h.bookings[0]}],responses:[{nbid:'87654321',suite:'Tibo',response_data:r},{nbid:'87654321',suite:'Ussuri',response_data:other}]});
 const register=tables.find(t=>t.name==='Consolidated Register');assert.equal(register.rows[0][register.columns.indexOf('Inbound Flight Arrival Time (Local)')],'10:30');
 assert.ok(register.columns.includes('Guest / InboundFlightNumber'));
});

test('flight-only columns are not mistaken for free-text travel info or reservation dates',()=>{
 const h=harness();
 const p=h.detectNightsBridgeColumns([['NBID','Room','Guest Name','Arrival Date','Last Night','Inbound Flight #','Outbound Flight Time'],['11112222','Tibo','Example Guest','2027-05-01','2027-05-02','AB123','10:00']]);
 assert.equal(p.arrivalDetailsIdx,-1);assert.equal(p.departureDetailsIdx,-1);assert.equal(p.inboundNumberIdx,5);assert.equal(p.outboundTimeIdx,6);assert.equal(p.checkinIdx,3);assert.equal(p.lastNightIdx,4);
});

test('flight fields in the guest portal use suite-local names and native time inputs',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 for(const direction of ['Inbound','Outbound']){
   assert.match(html,new RegExp('name="'+direction+'FlightUsed" value="Yes"'));
   assert.match(html,new RegExp('name="'+direction+'FlightUsed" value="No"'));
   assert.match(html,new RegExp('type="time" name="'+direction+'FlightTime"'));
   assert.match(html,new RegExp('name="'+direction+'Airline"'));
   assert.match(html,new RegExp('name="'+direction+'FlightNumber"'));
 }
});

test('suite flight import does not combine an existing airline with a time from an unidentified different guest flight',async()=>{
 const h=harness();
 const b={nbid:'87654321',checkIn:'2027-12-29',checkOut:'2028-01-01',guestCount:2,suites:[{name:'Tibo',guestCount:2,bedConfig:'King Bed'}]};
 h.bookings.push(b);
 h.responses.set(b.nbid+'_Tibo',{Guest1FullName:'Dr Alex Morgan van Dijk',InboundAirline:'Example Airways',InboundFlightUsed:'Yes'});
 const second=[...sample];second[2]='2';second[3]='Ms';second[4]='Other';second[5]='Guest';second[6]='224';
 const p=h.detectGuestSheetColumns([[...headers,'Inbound Airline','Inbound Flight Time'],[...sample,'',''],[...second,'','11:25']]);
 await h.applyLinkedGuestSheet(p,[b]);
 const r=h.responses.get(b.nbid+'_Tibo');
 assert.equal(r.InboundAirline,'Example Airways');assert.equal(r.InboundFlightTime,undefined);assert.equal(r.Guest2InboundFlightTime,'11:25');
});

function completeOneGuestForm(){
 return {BookingAgency:'N/A',HasGuest2:'No',ReasonsForStay:['N/A'],ReasonsForStayOther:'N/A',EmergencyContactDetails:'N/A',InsuranceDetails:'N/A',AdditionalInformation:'N/A',HowDidYouHear:'N/A',PrimaryEmail:'guest@example.com',CheckInDate:'2027-04-01',CheckOutDate:'2027-04-03',Guest1FullName:'Guest Example',Guest1Type:'Adult',Guest1VisitedBefore:'No',Guest1DOB:'1970-01-01',Guest1Nationality:'Canadian',Guest1HasDiet:'No',Guest1HasMed:'No',RoomConfiguration:'King Bed',TransportMethod:['Transfer'],ArrivalDetails:'Transfer 10:00',DepartureDetails:'Return 09:00',CheckInTime:'14h00',InboundFlightUsed:'No',OutboundFlightUsed:'No',GuestContactNumbers:'000 000 0000'};
}

test('booking-level checklist groups the exact outstanding fields by suite, named guest and shared fields',()=>{
 const h=harness();
 const b={nbid:'11112222',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:3,suites:[{name:'Tibo',guestCount:1},{name:'Ussuri',guestCount:2}]};
 const complete={...completeOneGuestForm(),suite:'Tibo'};
 const partial={...completeOneGuestForm(),suite:'Ussuri',HasGuest2:'Yes',HasGuest3:'No',InboundFlightNumber:'N/A',Guest2FullName:'Other <Guest>',Guest2Type:'Adult',Guest2VisitedBefore:'No',Guest2HasDiet:'No',Guest2HasMed:'No',InboundFlightUsed:'Yes',InboundAirline:'Example Airline'};
 const panel={innerHTML:''};h.doc.getElementById=()=>panel;
 h.renderBookingOutstanding(b,[complete,partial]);
 assert.match(panel.innerHTML,/3 outstanding fields · 1 of 2 suites/);
 assert.match(panel.innerHTML,/Tibo<\/span><span class="badge-status badge-complete">Complete/);
 assert.match(panel.innerHTML,/Ussuri<\/span><span class="badge-status badge-partial">Partial · 3 outstanding/);
 assert.match(panel.innerHTML,/Guest 2 — Other &lt;Guest&gt; · 2 outstanding/);
 assert.match(panel.innerHTML,/data-guest-field="Guest2DOB">date of birth/);
 assert.match(panel.innerHTML,/data-guest-field="Guest2Nationality">nationality/);
 assert.match(panel.innerHTML,/Suite \/ shared information · 1 outstanding/);
 assert.match(panel.innerHTML,/data-guest-field="InboundFlightTime">Inbound scheduled arrival time/);
 assert.doesNotMatch(panel.innerHTML,/<details class="outstanding-suite"(?! open)/);
});

test('booking checklist shows complete, pending and no-suite states without treating them as the same',()=>{
 const h=harness(),panel={innerHTML:''};h.doc.getElementById=()=>panel;
 const b={checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 h.renderBookingOutstanding(b,[{...completeOneGuestForm(),suite:'Tibo'}]);
 assert.match(panel.innerHTML,/All mandatory information complete/);
 assert.doesNotMatch(panel.innerHTML,/<ul>/);
 h.renderBookingOutstanding(b,[]);
 assert.match(panel.innerHTML,/Pending · \d+ outstanding/);
 assert.match(panel.innerHTML,/Guest 1 · \d+ outstanding/);
 h.renderBookingOutstanding({...b,suites:[]},[]);
 assert.match(panel.innerHTML,/No suites allocated/);
 assert.doesNotMatch(panel.innerHTML,/All mandatory information complete/);
});

test('all staff routes place the checklist above the operations summary and email dispatcher',()=>{
 for(const page of ['admin.html','administrator.html','staff.html']){
  const html=readFileSync(new URL('../'+page,import.meta.url),'utf8');
  const panel=html.indexOf('id="bookingOutstandingPanel"');
  assert.ok(panel>html.indexOf('id="staffBookingDetail"'));
  assert.ok(panel<html.indexOf('id="opsSummaryOutput"'));
  assert.ok(panel<html.indexOf('id="emailPreviewOutput"'));
 }
});

test('opening a booking loads fresh answers and prevents a slow old booking from replacing the new checklist',async()=>{
 const h=harness();
 const a={nbid:'11112222',contactName:'First Booking',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 const b={...a,nbid:'11113333',contactName:'Second Booking',suites:[{name:'Ussuri',guestCount:1}]};
 h.State.staffBookings=[a,b];h.bookings.push(a,b);
 const els=new Map();
 h.doc.getElementById=id=>{
   if(!els.has(id))els.set(id,{textContent:'',innerHTML:'',style:{},querySelectorAll:()=>[],querySelector:()=>null});
   return els.get(id);
 };
 h.doc.querySelectorAll=()=>[];
 let firstResolve;
 h.DataStore.getResponse=(id,suite)=>id===a.nbid?new Promise(resolve=>{firstResolve=resolve;}):Promise.resolve({...completeOneGuestForm(),Guest1Nationality:'',suite});
 const openingFirst=h.app.openBookingDetail(a.nbid);
 while(!firstResolve)await Promise.resolve();
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/Checking outstanding/);
 await h.app.openBookingDetail(b.nbid);
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/Ussuri/);
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/nationality/);
 assert.doesNotMatch(els.get('bookingOutstandingPanel').innerHTML,/Tibo/);
 firstResolve({...completeOneGuestForm(),suite:'Tibo'});
 await openingFirst;
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/Ussuri/);
 assert.doesNotMatch(els.get('bookingOutstandingPanel').innerHTML,/Tibo/);
 assert.equal(h.State.staffCompletion.get(JSON.stringify([b.nbid,'Ussuri'])).outstanding.length,1);
});

test('booking response-load error gives an explicit retry instead of an incorrect completion claim',async()=>{
 const h=harness(),b={nbid:'11112222',contactName:'Test Booking',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 h.State.staffBookings=[b];h.bookings.push(b);
 const els=new Map();
 h.doc.getElementById=id=>{
   if(!els.has(id))els.set(id,{textContent:'previous',innerHTML:'',style:{},querySelectorAll:()=>[],querySelector:()=>null});
   return els.get(id);
 };
 h.doc.querySelectorAll=()=>[];
 h.DataStore.getResponse=async()=>{throw Error('Synthetic connection failure');};
 await h.app.openBookingDetail(b.nbid);
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/Guest information could not be loaded/);
 assert.match(els.get('bookingOutstandingPanel').innerHTML,/Retry/);
 assert.equal(els.get('opsSummaryOutput').textContent,'');
 assert.equal(els.get('roomingDetailsContainer').textContent,'');
});

function guestFormHarness(form={}){
 const timers=new Map();let timerID=0;
 const h=harness({setTimeout:(callback,ms)=>{const id=++timerID;timers.set(id,{callback,ms});return id;},clearTimeout:id=>timers.delete(id)}),elements=new Map(),saves=[];
 const booking={nbid:'11112222',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 h.State.activeSession={nbid:booking.nbid,suite:'Tibo',booking};
 h.State.formData={...form};h.State.currentScreen='guestFormScreen';
 const element=()=>({style:{},classList:{add(){},remove(){},toggle(){}},innerHTML:'',textContent:'',hidden:false,disabled:false,querySelectorAll:()=>[],querySelector:()=>null});
 h.doc.getElementById=id=>{
   if(!elements.has(id))elements.set(id,element());
   return elements.get(id);
 };
 const active=element();
 h.doc.querySelector=selector=>selector==='.step-container.active'?active:null;
 h.doc.querySelectorAll=()=>[];
 h.DataStore.saveResponse=async(nbid,suite,data,isComplete,options={})=>{
   saves.push({nbid,suite,data:{...data},isComplete,submitted:options.submitted===true});
   h.responses.set(nbid+'_'+suite,{...data,Status:isComplete?'Complete':'Partial'});
   return {...data,Status:isComplete?'Complete':'Partial'};
 };
 const fireTimers=()=>{const pending=[...timers.values()];timers.clear();pending.forEach(x=>x.callback());};
 return {h,elements,saves,active,booking,timers,fireTimers};
}

test('typing autosaves without advancing or submitting, and a short series of keystrokes is debounced',async()=>{
 const {h,elements,saves,active,timers,fireTimers}=guestFormHarness({});
 const input={name:'PrimaryEmail',value:'e'};
 active.querySelectorAll=selector=>selector.startsWith('input[type="text"]')?[input]:[];
 h.scheduleGuestAutosave();
 input.value='example@example.com';h.scheduleGuestAutosave();
 assert.equal(saves.length,0);
 assert.equal(timers.size,1);
 assert.equal([...timers.values()][0].ms,750);
 assert.equal(elements.get('autosavePill').textContent,'Saving…');
 fireTimers();
 await h.State.guestAutosavePromise;
 assert.equal(saves.length,1);
 assert.equal(saves[0].data.PrimaryEmail,'example@example.com');
 assert.equal(saves[0].isComplete,false);
 assert.equal(saves[0].submitted,false);
 assert.equal(h.State.currentSectionIndex,0);
 assert.equal(h.State.currentScreen,'guestFormScreen');
 assert.equal(elements.get('autosavePill').textContent,'✓ Saved');
});

test('only the final step has Save & Submit; intermediate steps have Continue and no submit button',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 assert.doesNotMatch(html,/formSaveNowBtn|submitFormNow/);
 const {h,elements}=guestFormHarness({Status:'Partial'});
 h.app.startGuestForm();
 assert.equal(elements.get('formNextBtn').textContent,'Continue →');
 assert.equal(h.app.submitFormNow,undefined);
});

test('Continue advances past an unanswered mandatory field and autosaves without submitting',async()=>{
 const {h,elements,saves}=guestFormHarness({CheckInDate:'2027-04-01'});
 await h.app.nextFormStep();
 assert.equal(h.State.currentSectionIndex,1);
 assert.equal(h.State.currentScreen,'guestFormScreen');
 assert.equal(saves.length,1);
 assert.equal(saves[0].isComplete,false);
 assert.equal(saves[0].submitted,false);
 assert.ok(!h.State.formData.PrimaryEmail);
 assert.match(elements.get('formProgressText').textContent,/Step 2 of/);
});

test('final step submits partially completed form and completed form separately',async()=>{
 const {h,elements,saves}=guestFormHarness({Guest1FullName:'Example Guest'});
 h.State.currentSectionIndex=12; // final visible section when no celebration is selected
 await h.app.nextFormStep();
 assert.equal(h.State.currentScreen,'guestCompleteScreen');
 assert.equal(saves[0].isComplete,false);
 assert.equal(saves[0].submitted,true);
 assert.match(elements.get('guestSubmissionStatus').textContent,/Submitted · \d+ outstanding fields/);
 assert.match(elements.get('guestSubmissionMessage').textContent,/suite PIN/);
 h.State.formData=completeOneGuestForm();
 h.State.currentSectionIndex=12;
 await h.app.nextFormStep();
 assert.equal(h.State.currentScreen,'guestCompleteScreen');
 assert.equal(saves[1].isComplete,true);
 assert.equal(h.State.formData.Status,'Complete');
 assert.match(elements.get('guestSubmissionStatus').textContent,/Complete — all mandatory information received/);
});

test('server save failure never displays a successful confirmation; inputs remain available for retry',async()=>{
 const {h,elements}=guestFormHarness({Guest1FullName:'Example Guest'});
 h.State.currentSectionIndex=12;
 h.DataStore.saveResponse=async()=>{throw Error('Synthetic database failure');};
 await h.app.nextFormStep();
 assert.equal(h.State.currentScreen,'guestFormScreen');
 assert.equal(h.State.formData.Guest1FullName,'Example Guest');
 assert.match(h.notices.join(' '),/Synthetic database failure/);
 assert.equal(elements.get('formNextBtn').disabled,false);
});

test('notification failure after a confirmed save displays a warning without blocking submission',async()=>{
 const {h,elements}=guestFormHarness({Guest1FullName:'Example Guest'});
 h.State.currentSectionIndex=12;
 h.DataStore.saveResponse=async()=>({notificationWarning:'Saved, email notification failed.'});
 await h.app.nextFormStep();
 assert.equal(h.State.currentScreen,'guestCompleteScreen');
 assert.equal(elements.get('guestSubmissionWarning').hidden,false);
 assert.match(elements.get('guestSubmissionWarning').textContent,/Saved, email notification failed/);
});

test('returning to a previously submitted partial form restores saved answers and displays the outstanding checklist',()=>{
 const {h,elements,saves}=guestFormHarness({Status:'Partial',Guest1FullName:'Example Guest',CheckInDate:'2027-04-01',CheckOutDate:'2027-04-03',Guest1Nationality:'Canadian'});
 h.app.startGuestForm();
 assert.equal(h.State.currentScreen,'guestFormScreen');
 assert.equal(h.State.formData.Guest1FullName,'Example Guest');
 assert.equal(h.State.formData.Guest1Nationality,'Canadian');
 assert.equal(h.State.showMissingFields,true);
 assert.match(elements.get('completionMissingPanel').innerHTML,/Still to complete/);
 assert.match(elements.get('completionMissingPanel').innerHTML,/date of birth/);
 assert.equal(saves.length,0);
 assert.equal(elements.get('formNextBtn').textContent,'Continue →');
});

test('Continue waits for an in-flight autosave then flushes the newest typing, never allowing an older response to overwrite it',async()=>{
 const {h,elements,active,timers,fireTimers}=guestFormHarness({});
 const input={name:'PrimaryEmail',value:'first@example.com'};
 active.querySelectorAll=selector=>selector.startsWith('input[type="text"]')?[input]:[];
 const saves=[];let release;
 h.DataStore.saveResponse=async(nbid,suite,data,isComplete,options={})=>{
   saves.push({data:{...data},submitted:!!options.submitted});
   if(saves.length===1)await new Promise(resolve=>{release=resolve;});
   return {Status:'Partial'};
 };
 h.scheduleGuestAutosave();fireTimers();
 assert.equal(saves.length,1);
 input.value='newest@example.com';h.scheduleGuestAutosave();
 const navigation=h.app.nextFormStep();
 await Promise.resolve();
 assert.equal(saves.length,1);
 assert.equal(h.State.currentSectionIndex,0);
 assert.equal(timers.size,0);
 release();
 await navigation;
 assert.equal(saves.length,2);
 assert.equal(saves[0].data.PrimaryEmail,'first@example.com');
 assert.equal(saves[1].data.PrimaryEmail,'newest@example.com');
 assert.equal(h.State.currentSectionIndex,1);
 assert.equal(elements.get('autosavePill').textContent,'✓ Saved');
});

test('new text entered during a slow background save remains queued and is saved after that request',async()=>{
 const {h,elements,active,fireTimers}=guestFormHarness({});
 const field={name:'PrimaryEmail',value:'first@example.com'};
 active.querySelectorAll=selector=>selector.startsWith('input[type="text"]')?[field]:[];
 const saves=[];let release;
 h.DataStore.saveResponse=async(nbid,suite,data)=>{
   saves.push({...data});
   if(saves.length===1)await new Promise(resolve=>{release=resolve;});
 };
 h.scheduleGuestAutosave();fireTimers();
 field.value='latest@example.com';h.scheduleGuestAutosave();fireTimers();
 assert.equal(saves.length,1);
 assert.equal(elements.get('autosavePill').textContent,'Saving…');
 release();
 // allow the queued save and completion callbacks to finish
 for(let i=0;i<5;i++){await Promise.resolve();if(h.State.guestAutosavePromise)await h.State.guestAutosavePromise;}
 assert.equal(saves.length,2);
 assert.equal(saves[1].PrimaryEmail,'latest@example.com');
 assert.equal(elements.get('autosavePill').textContent,'✓ Saved');
});

test('all guest-form questions are marked mandatory and N/A interests cannot coexist with selected interests',()=>{
 const html=readFileSync(new URL('../index.html',import.meta.url),'utf8');
 const form=html.slice(html.indexOf('id="sec-welcome"'),html.indexOf('id="completionMissingPanel"'));
 const labels=[...form.matchAll(/<label class="field-label"[^>]*>(.*?)<\/label>/gs)];
 assert.ok(labels.length>40);
 for(const label of labels)assert.match(label[1],/class="req"/,label[1]);
 assert.match(form,/value="N\/A"><label class="option-card-label">N\/A/);
 const h=harness();
 const choices=['Tiger photography','Bird photography','N/A'].map(value=>({value,checked:true,closest(selector){return selector==='.option-card'?{classList:{remove(){}}}:grid;}}));
 const grid={querySelectorAll:()=>choices};
 h.syncInterestChoices(choices[2]);
 assert.deepEqual(choices.map(c=>c.checked),[false,false,true]);
 choices[0].checked=true;h.syncInterestChoices(choices[0]);
 assert.deepEqual(choices.map(c=>c.checked),[true,false,false]);
 const display={style:{}},drive={checked:false};
 h.doc.getElementById=()=>display;h.doc.querySelector=()=>drive;
 h.syncSelfDriveField();assert.equal(display.style.display,'none');
 drive.checked=true;h.syncSelfDriveField();assert.equal(display.style.display,'block');
});

test('exports preserve explicit non-applicability and reflect new outstanding fields',()=>{
 const h=harness(),form=completeOneGuestForm();
 delete form.HowDidYouHear;
 const booking={nbid:'11112222',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 const data=h.buildFullExport({bookings:[{nbid:booking.nbid,booking_data:booking}],responses:[{nbid:booking.nbid,suite:'Tibo',status:'Complete',response_data:form}]});
 const table=data.tables.find(t=>t.name==='Suites & All Form Fields');
 assert.equal(table.rows[0][table.columns.indexOf('Suite Form Status')],'Partial');
 assert.equal(table.rows[0][table.columns.indexOf('Form / BookingAgency')],'N/A');
 assert.ok(table.rows[0][table.columns.indexOf('Outstanding Mandatory Fields')].includes('How you heard about Kishindo (or N/A)'));
});

test('anchor cannot open or execute either import or cancellation path, even when invoked directly', async()=>{
 const h=harness(),ui=installImportUI(h);
 h.app.currentStaffRole='anchor';
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([headers,sample]);
 h.State.selectedBookingNBID='87654321';
 h.bookings.push({nbid:'87654321',stage:'Confirmed'});
 h.State.staffBookings=h.bookings;
 let writes=0;
 h.DataStore.saveBooking=async()=>{writes++;};
 h.app.openNightsBridgeModal();
 await h.processNightsBridgeImport();
 assert.equal(ui.status.dataset.kind,'error');
 assert.match(ui.status.textContent,/Administrators only/);
 await h.app.toggleCancelCurrentBooking();
 await h.app.toggleCancelBooking();
 assert.equal(h.bookings[0].stage,'Confirmed');
 await assert.rejects(h.DataStore.saveImportBookings([]),/Administrators only/);
 await assert.rejects(h.DataStore.saveImportResponse('87654321','Tibo',{},false),/Administrators only/);
 assert.equal(writes,0);
 assert.ok(h.notices.some(message=>/Cancelling or restoring.*Administrators/.test(message)));
});

test('confirmation email uses the actual occupancy and additional day beds, without treating every guest as adult',()=>{
 const h=harness();const preview={textContent:''};
 h.doc.getElementById=()=>preview;
 const booking={nbid:'12345678',contactName:'Synthetic Family',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:4,suites:[{name:'Ussuri',guestCount:4,adultCount:2,childCount:2,bedConfig:'King Bed'}]};
 for(const stage of ['provisional','confirmed','outstanding','paid']){
  h.updateEmailPreview(booking,stage);assert.match(preview.textContent,/2 adults \+ 2 children/);assert.match(preview.textContent,/King Bed \+ 2 day beds/);
 }
 booking.suites[0].adultCount=4;booking.suites[0].childCount=0;
 h.updateEmailPreview(booking,'paid');assert.match(preview.textContent,/4 adults/);
 delete booking.suites[0].adultCount;delete booking.suites[0].childCount;
 h.updateEmailPreview(booking,'paid');assert.match(preview.textContent,/4 guests \(adult\/child breakdown unconfirmed\)/);
});
test('single-suite import preserves explicit adult and child totals and day-bed count',async()=>{
 const h=harness();
 const row=[...sample];row[1]='2 Ussuri';row[17]=2;
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Number of Children'],[...row,2]]);
 h.State.pendingGuestParsedColumns={nbidIdx:0,dataRows:[]};
 await h.processNightsBridgeImport();const b=h.bookings[0];
 assert.equal(b.suites[0].guestCount,4);assert.equal(b.suites[0].adultCount,2);assert.equal(b.suites[0].childCount,2);assert.equal(b.suites[0].extraBedCount,2);
});


test('copyable lodge handover omits unknown details and includes explicit negative declarations',()=>{
 const h=harness(), b={nbid:'87654321',contactName:'Example Guest',guestCount:4,suites:[{name:'Ussuri',guestCount:4,adultCount:2,childCount:2,bedConfig:'King Bed'}]};
 const r={suite:'Ussuri',Guest1FullName:'Example Guest',Guest1DietaryRequirements:'TBC',Guest1MedicalConditions:'Pending'};
 let report=h.buildOperationsSummary(b,[r]);
 assert.match(report,/Ussuri - King Bed \+ 2 day beds/);
 assert.doesNotMatch(report,/Dietary Notes:|Allergies or Medical Notes:|TBC|Pending/);
 assert.doesNotMatch(report,/outstanding|Guest [234] -/i);
 for(let i=1;i<=4;i++){r[`Guest${i}HasDiet`]='No';r[`Guest${i}HasMed`]='No';}
 report=h.buildOperationsSummary(b,[r]);
 assert.match(report,/Dietary Notes:\n    • None declared/);
 assert.doesNotMatch(report,/Allergies or Medical Notes:/);
 r.Guest3HasDiet='Yes';r.Guest3DietaryRequirements='Gluten free';r.Guest4HasMed='Yes';r.Guest4MedicalConditions='Example allergy';
 report=h.buildOperationsSummary(b,[r]);
 assert.match(report,/Ussuri Guest 3 - Gluten free/);
 assert.doesNotMatch(report,/Example allergy|Allergies or Medical Notes/);
 assert.doesNotMatch(report,/outstanding/i);
});


test('payment dates use the local current date, 14 calendar days and 45 days before check-in',()=>{
 const h=harness();
 assert.equal(h.kishindoToday(new Date('2026-12-28T22:05:00Z')),'2026-12-29');
 const example=h.paymentDates({bookingDate:'2026-12-29',checkIn:'2027-04-01'},'2026-12-29');
 assert.equal(example.depositDue,'2027-01-12');assert.equal(example.balanceDue,'2027-02-15');
 const normal=h.provisionalPaymentSchedule({bookingDate:'2026-12-29',checkIn:'2027-04-01'},'2026-12-29');
 assert.match(normal,/Deposit \(25%\) Due: +12 January 2027/);assert.match(normal,/Final Balance \(75%\) Due: +15 February 2027/);assert.doesNotMatch(normal,/Deposit \(50%\)|Full Payment/);
 const sameDay=h.paymentDates({bookingDate:'2026-12-29',checkIn:'2027-02-26'},'2026-12-29');
 assert.equal(sameDay.depositDue,'');assert.equal(sameDay.balanceDue,'2027-01-12');assert.equal(sameDay.fullPaymentOnly,true);
 const dueEarlier=h.provisionalPaymentSchedule({bookingDate:'2026-12-29',checkIn:'2027-02-18',depositDue:'2026-12-29',balanceDue:'2027-12-25'},'2026-12-29');
 assert.match(dueEarlier,/Full Payment \(100%\) Due: +4 January 2027/);assert.doesNotMatch(dueEarlier,/Deposit \(|21 days|25 December 2027/);
 const overdue=h.provisionalPaymentSchedule({bookingDate:'2026-12-29',checkIn:'2027-01-05'},'2026-12-29');
 assert.match(overdue,/Full Payment \(100%\) Due: +Immediately/);assert.doesNotMatch(overdue,/Deposit \(/);
 const overdueOld=h.provisionalPaymentSchedule({bookingDate:'2026-08-15',checkIn:'2027-01-05'},'2026-12-29');
 assert.match(overdueOld,/Full Payment \(100%\) Due: +Immediately/);assert.doesNotMatch(overdueOld,/Deposit \(/);
 const known=h.paymentDates({createdAt:'2026-12-01T00:00:00Z',checkIn:'2027-04-01'},'2026-12-29');
 assert.equal(known.depositDue,'2026-12-15');
 const imported=h.paymentDates({createdAt:'2026-12-01T00:00:00Z',importedBy:'test',checkIn:'2027-04-01'},'2026-12-29');
 assert.equal(imported.depositDue,'2027-01-12');
});

test('master import maps the actual booking date and calculates both payment deadlines without overwriting saved dates',async()=>{
 const h=harness();const row=[...sample,'2026-12-29'];
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Date of booking'],row]);
 assert.equal(h.State.pendingParsedColumns.bookingDateIdx,headers.length);
 await h.processNightsBridgeImport();
 assert.equal(h.bookings[0].bookingDate,'2026-12-29');assert.equal(h.bookings[0].depositDue,'2027-01-12');assert.equal(h.bookings[0].balanceDue,'2027-11-14');
 const next=[...row];next[next.length-1]='2026-12-30';
 h.State.pendingParsedColumns=h.detectNightsBridgeColumns([[...headers,'Date of booking'],next]);await h.processNightsBridgeImport();
 assert.equal(h.bookings[0].bookingDate,'2026-12-29');assert.equal(h.bookings[0].depositDue,'2027-01-12');
});


test('staff suite allocation shows a read-only day-bed field for Tibo and Ussuri only',()=>{
 const h=harness();
 for(const prefix of ['nb','eb']){
   const elements={};
   for(let i=1;i<=4;i++)for(const key of ['suite','occupancy','pax','adults','children','daybeds','extra_bed','extra_bed_label','capacity_warning'])elements[`${prefix}_${key}_${i}`]={value:'',hidden:false};
   elements[prefix+'_guests']={value:0};h.doc.getElementById=id=>elements[id]||null;
   for(const [i,name,pax] of [[1,'Tibo',4],[2,'Ussuri',3],[3,'Zaria',2],[4,'Guide',2]]){elements[`${prefix}_suite_${i}`].value=name;elements[`${prefix}_pax_${i}`].value=pax;}
   h.syncStaffOccupancy(prefix);
   assert.equal(elements[`${prefix}_daybeds_1`].value,'2 day beds (fixed)');assert.equal(elements[`${prefix}_extra_bed_1`].hidden,false);
   assert.equal(elements[`${prefix}_daybeds_2`].value,'1 day bed (fixed)');assert.equal(elements[`${prefix}_extra_bed_2`].hidden,false);
   assert.equal(elements[`${prefix}_extra_bed_3`].hidden,true);assert.equal(elements[`${prefix}_extra_bed_4`].hidden,true);
   elements[`${prefix}_pax_3`].value=4;h.syncStaffOccupancy(prefix);assert.equal(elements[`${prefix}_capacity_warning_3`].hidden,false);assert.equal(elements[`${prefix}_extra_bed_3`].hidden,true);
   elements[`${prefix}_suite_1`].value='';h.syncStaffOccupancy(prefix);assert.equal(elements[`${prefix}_occupancy_1`].hidden,true);assert.equal(elements[`${prefix}_extra_bed_1`].hidden,true);
 }
 for(const file of ['admin.html','administrator.html','staff.html']){
   const html=readFileSync(new URL('../'+file,import.meta.url),'utf8');
   for(const prefix of ['nb','eb'])for(let i=1;i<=4;i++)assert.match(html,new RegExp(`id="${prefix}_daybeds_${i}" type="text" readonly`));
 }
});

function staffRefreshHarness(){
 const h=harness({keepDashboard:true}),elements=new Map();h.DataStore.getAllResponses=async()=>Object.fromEntries(h.responses);
 h.doc.getElementById=id=>{if(!elements.has(id))elements.set(id,{style:{},textContent:'',innerHTML:'',hidden:false,disabled:false,querySelectorAll:()=>[],querySelector:()=>null,classList:{add(){},remove(){}}});return elements.get(id)};
 h.doc.querySelectorAll=()=>[];
 return {h,elements};
}
test('staff returning to dashboard reloads all guest answers and recomputes completion',async()=>{
 const {h,elements}=staffRefreshHarness();
 const b={nbid:'99991111',contactName:'Original name',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 h.bookings.push(b);
 await h.loadStaffDashboard();
 assert.match(elements.get('staffBookingsList').innerHTML,/Pending/);
 h.responses.set(b.nbid+'_Tibo',{...completeOneGuestForm(),nbid:b.nbid,suite:'Tibo'});
 h.bookings[0]={...b,contactName:'Updated name'};
 h.State.selectedBookingNBID=b.nbid;
 await h.closeBookingDetail();
 assert.equal(h.State.staffBookings[0].contactName,'Updated name');
 assert.equal(h.State.staffCompletion.get(JSON.stringify([b.nbid,'Tibo'])).status,'Complete');
 assert.match(elements.get('staffBookingsList').innerHTML,/Updated name/);
});
test('opening a booking reloads reservation metadata as well as answers',async()=>{
 const {h,elements}=staffRefreshHarness(),b={nbid:'99991112',contactName:'Old name',checkIn:'2027-04-01',checkOut:'2027-04-03',guestCount:1,suites:[{name:'Tibo',guestCount:1}]};
 h.State.staffBookings=[b];h.bookings.push({...b,contactName:'Fresh name'});
 h.responses.set(b.nbid+'_Tibo',{...completeOneGuestForm()});
 await h.app.openBookingDetail(b.nbid);
 assert.match(elements.get('detailNbidTitle').textContent,/Fresh name/);
 assert.equal(h.State.staffBookings[0].contactName,'Fresh name');
});
test('saved session is restored for admins and anchors using verified server role, without a new password sign-in',async()=>{
 for(const role of ['admin','anchor']){
  const {h,elements}=staffRefreshHarness();let signouts=0;
  h.DataStore.auth={getSession:async()=>({data:{session:{access_token:'synthetic'}}}),getUser:async()=>({data:{user:{email:'example@example.invalid'}}}),signOut:async()=>{signouts++}};
  h.DataStore.getStaffUser=async()=>({role,name:'Synthetic Staff'});
  assert.equal(await h.restoreStaffSession(),true);
  assert.equal(h.app.currentStaffRole,role);
  assert.equal(elements.get('importNightsBridgeBtn').style.display,role==='admin'?'inline-flex':'none');
  assert.equal(signouts,0);
 }
});

test('missing-field links are admin-only; anchor sees exact read-only labels',()=>{
 const h=harness(),panel={innerHTML:''};h.doc.getElementById=()=>panel;
 const booking={nbid:'1234',stage:'Confirmed',suites:[{name:'Tibo',guestCount:1}]};
 h.renderBookingOutstanding(booking,[]);assert.match(panel.innerHTML,/data-guest-field="Guest1DOB"/);
 h.app.currentStaffRole='anchor';h.renderBookingOutstanding(booking,[]);assert.doesNotMatch(panel.innerHTML,/data-guest-field=/);assert.match(panel.innerHTML,/<li>date of birth<\/li>/);
});


test('operations copy gives every embedded line a visible nested bullet and escapes the preview',()=>{
 const h=harness(),b={nbid:'12345678',checkIn:'2027-02-01',checkOut:'2027-02-03',guestCount:2,suites:[{name:'Tibo',guestCount:2}]};
 const r={suite:'Tibo',Guest1FullName:'Synthetic One',Guest2FullName:'Synthetic Two',GuestContactNumbers:'Person One 000 000 0000\r\nPerson Two 000 000 0001',ArrivalDetails:'Vehicle <example> & trailer\nDriving from town',DepartureDetails:'Vehicle\rDriving to town',Guest1HasDiet:'Yes',Guest1DietaryRequirements:'No peanuts\nNo shellfish',AdditionalInformation:'Note one\n\nNote two'};
 const before=JSON.stringify(r),summary=h.buildOperationsSummary(b,[r]);
 for(const expected of ['— Arrival details:\n    • Vehicle <example> & trailer\n    • Driving from town','— Departure details:\n    • Vehicle\n    • Driving to town','— Dietary Notes:\n    • Synthetic One - No peanuts\n    • No shellfish','— Special Requests:\n    • Note one\n    • Note two'])assert.ok(summary.includes(expected),expected);
 assert.ok(summary.split('\n').every(line=>!line||line.startsWith('— ')||line.startsWith('    • ')||line.startsWith('        – ')));
 assert.doesNotMatch(summary,/000 000 000[01]|Guest mobile|Booking reference|Birth dates/);
 const preview=h.operationsSummaryMarkup(summary);
 assert.match(preview,/class="ops-summary-line is-detail">    • Vehicle &lt;example&gt; &amp; trailer<\/span>/);
 assert.equal(preview.split('\n').length,summary.split('\n').length);
 assert.equal(preview.replace(/<\/?span[^>]*>/g,'').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&amp;/g,'&'),summary);
 assert.equal(JSON.stringify(r),before);
});


test('NightsBridge operational notes contain exactly Sharon-approved categories in order, with no private administrative information',()=>{
 const h=harness();
 const b={nbid:'12345678',contactName:'Booking contact',contactEmail:'synthetic@example.invalid',checkIn:'2027-03-01',checkOut:'2027-03-04',guestCount:2,suites:[{name:'Tibo',guestCount:2,adultCount:2,childCount:0,bedConfig:'King Bed'}]};
 const r={suite:'Tibo',Guest1FullName:'Example One',Guest2FullName:'Example Two',Guest1DOB:'1980-02-03',Guest1Nationality:'Example country',Guest1Type:'Adult',Guest1HasMed:'Yes',Guest1MedicalConditions:'Private medical note',Guest1HasDiet:'Yes',Guest1DietaryRequirements:'Peanut allergy',Guest2HasDiet:'No',GuestContactNumbers:'Private phone',Guest1InsuranceDetails:'Private personal insurance',InsuranceDetails:'Private insurance',EmergencyContactDetails:'Private emergency contact',PrimaryEmail:'Private contact email',HowDidYouHear:'Private marketing answer',Guest1VisitedBefore:'Yes',Guest1VisitYear:'1994',ReasonsForStay:'Photography',ReasonsForStayOther:'Imported special instruction',SpecialOccasions:'Anniversary',AdditionalInformation:'Extra pillows',ArrivalDetails:'Meet at airport',DepartureDetails:'Transfer at 09:00',InboundFlightUsed:'Yes',InboundAirline:'Example Airways',InboundFlightNumber:'EX123',InboundFlightTime:'10:30',OutboundFlightUsed:'Yes',OutboundAirline:'Example Airways',OutboundFlightNumber:'EX456',OutboundFlightTime:'12:30',TransportMethod:'Road shuttle',CheckInTime:'14h00',RoomConfiguration:'Twin Beds'};
 const before=JSON.stringify([b,r]), summary=h.buildOperationsSummary(b,[r]);
 assert.deepEqual(summary.split('\n').filter(line=>line.startsWith('— ')).map(line=>line.slice(2,line.indexOf(':'))),['Guest Names','Arrival details','Departure details','Dietary Notes','Bed Configuration','Room list','Special Requests']);
 for(const value of ['Example One','Example Two','Meet at airport','EX123','10:30','Transfer at 09:00','EX456','12:30','Peanut allergy','Twin Beds','Tibo:\n        – Example One\n        – Example Two','Imported special instruction','Anniversary','Extra pillows'])assert.ok(summary.includes(value),value);
 assert.doesNotMatch(summary,/Private|1980|1994|Example country|12345678|synthetic@example|outstanding|Adult \/ child|Photography/);
 assert.equal(JSON.stringify([b,r]),before);
});


test('one shared arrival and departure are shown once per booking, regardless of number of suites or repeated guest fields',()=>{
 const h=harness(),b={nbid:'12345',guestCount:3,suites:['Tibo','Ussuri','Zaria'].map(name=>({name,guestCount:1}))};
 const responses=b.suites.map((s,i)=>({suite:s.name,Guest1FullName:'Synthetic Guest '+i,ArrivalDetails:'Road transfer at 14:00',DepartureDetails:'Pickup at 09:30',Guest1ArrivalDetails:'Road transfer at 14:00',Guest1DepartureDetails:'Pickup at 09:30'}));
 // Normalise harmless whitespace and letter-case differences for deduplication.
 responses[1].ArrivalDetails=' road transfer  at 14:00 ';
 const report=h.buildOperationsSummary(b,responses);
 assert.match(report,/— Arrival details:\n    • Road transfer at 14:00\n\n— Departure details:\n    • Pickup at 09:30/);
 assert.equal((report.match(/road transfer/gi)||[]).length,1);
 assert.equal((report.match(/Pickup at 09:30/g)||[]).length,1);
 assert.doesNotMatch(report,/Tibo: Road transfer|Ussuri: Pickup/);
});

test('different travel arrangements are labelled only in the direction that differs, grouping suites with an identical plan',()=>{
 const h=harness(),b={nbid:'12345',guestCount:3,suites:['Tibo','Ussuri','Zaria'].map(name=>({name,guestCount:1}))};
 const responses=b.suites.map((s,i)=>({suite:s.name,Guest1FullName:'Synthetic Guest '+i,ArrivalDetails:'Shared arrival',DepartureDetails:i===2?'Separate pickup':'Shared pickup'}));
 let report=h.buildOperationsSummary(b,responses);
 assert.match(report,/— Arrival details:\n    • Shared arrival\n\n— Departure details:\n    • Tibo & Ussuri:\n        – Shared pickup\n    • Zaria:\n        – Separate pickup/);
 responses[2].Guest1ArrivalDetails='Separate guest transfer';
 report=h.buildOperationsSummary(b,responses);
 assert.match(report,/— Arrival details:\n    • Tibo & Ussuri & Zaria:\n        – Shared arrival\n    • Synthetic Guest 2:\n        – Separate guest transfer/);
 // If one arrangement is known and other suites are unfilled, no missing data
 // or exception label is manufactured.
 responses[0].DepartureDetails='';responses[1].DepartureDetails='TBC';
 report=h.buildOperationsSummary(b,responses);
 assert.match(report,/— Departure details:\n    • Separate pickup\n/);
 assert.doesNotMatch(report,/TBC|outstanding/);
});


test('narrow NightsBridge note box receives short, separated lines rather than concatenated transport details',()=>{
 const h=harness(),b={nbid:'12345',guestCount:2,suites:[{name:'Tibo',guestCount:2,bedConfig:'King Bed'}]};
 const r={suite:'Tibo',Guest1FullName:'Example One',Guest2FullName:'Example Two',ArrivalDetails:'Example vehicle\nDriving from Eastern Cape',TransportMethod:'Self-driving',SelfDriveDeparture:'Example town',CheckInTime:'14h00',DepartureDetails:'Example vehicle\nDriving to Gauteng'};
 const note=h.buildOperationsSummary(b,[r]);
 assert.match(note,/— Guest Names:\n    • Example One\n    • Example Two\n\n— Arrival details:\n    • Example vehicle\n    • Driving from Eastern Cape\n    • Departure town: Example town\n    • Check-in: 14h00\n\n— Departure details:\n    • Example vehicle\n    • Driving to Gauteng/);
 assert.doesNotMatch(note,/;|Transport: Self-driving/);
 assert.match(note,/— Room list:\n    • Tibo:\n        – Example One\n        – Example Two/);
});


test('shared special requests appear once across suites and fields, with redundant N/A removed',()=>{
 const h=harness(),b={nbid:'12345',guestCount:3,suites:['Tibo','Ussuri','Zaria'].map(name=>({name,guestCount:1}))};
 const responses=b.suites.map(({name})=>({suite:name,SpecialOccasions:'N/A',AdditionalInformation:'N/A',ReasonsForStayOther:'Prioritise bird photography'}));
 responses[1].AdditionalInformation=' prioritise   bird photography ';
 const before=JSON.stringify(responses),summary=h.buildOperationsSummary(b,responses);
 const special=summary.split('— Special Requests:')[1];
 assert.equal(special,'\n    • Prioritise bird photography');
 assert.equal(JSON.stringify(responses),before);
});

test('distinct special requests are attributed to the correct suites without repeating a shared request',()=>{
 const h=harness(),b={nbid:'12345',guestCount:3,suites:['Tibo','Ussuri','Zaria'].map(name=>({name,guestCount:1}))};
 const responses=b.suites.map(({name})=>({suite:name,SpecialOccasions:'N/A',ReasonsForStayOther:'Private bird photography'}));
 responses[0].AdditionalInformation='Extra pillows';
 responses[1].AdditionalInformation='Extra pillows';
 responses[2].AdditionalInformation='Anniversary dinner';
 let special=h.buildOperationsSummary(b,responses).split('— Special Requests:')[1];
 assert.equal(special,'\n    • Private bird photography\n    • Tibo & Ussuri:\n        – Extra pillows\n    • Zaria:\n        – Anniversary dinner');
 for(const response of responses){response.ReasonsForStayOther='N/A';response.AdditionalInformation='None';}
 special=h.buildOperationsSummary(b,responses).split('— Special Requests:')[1];
 assert.equal(special,'\n    • N/A');
 for(const response of responses){response.SpecialOccasions='';response.ReasonsForStayOther='TBC';response.AdditionalInformation='';}
 assert.doesNotMatch(h.buildOperationsSummary(b,responses),/Special Requests:|TBC/);
});
